"""Main GUI application for audio analysis."""

from __future__ import annotations

import logging
import queue
import sys
from threading import Thread
from typing import Optional, Callable

from PyQt6.QtCore import Qt, QTimer
from PyQt6.QtWidgets import (
    QApplication,
    QCheckBox,
    QComboBox,
    QGroupBox,
    QLabel,
    QMainWindow,
    QPushButton,
    QWidget,
)

from src.config import AUDIO_BLOCK_SIZE, GUI_REFRESH_MS, HIGH_RES_TIMER, JOBS_USE_PROCESSES, API_HOST, API_PORT
from src.engine import AudioPipeline, FeatureCache, prewarm_job_processes
from src.engine.priority import enable_high_resolution_timer
from src.sources import AudioInputSource, ApplicationAudioSource, AudioChunk, SystemLoopbackSource
from qt_ui_kit import HeaderLabel, LogRangeSelector, apply_theme, hbox, set_role, title_label, vbox
from qt_ui_kit.theme import SPACE_SM, SPACE_XS
from src.gui.audio_devices import get_available_audio_devices, get_loopback_devices, get_running_applications, AudioDevice
from src.gui.analysis_logger import AnalysisLogger
from src.gui.metrics_display import RealTimeMetricsDisplay
from src.analysis.tiers.features import FastFeatures, MediumFeatures, SlowFeatures
from src.api import AnalysisAPIServer

logger = logging.getLogger(__name__)

# The Performance panel refreshes every this many display updates (~0.5 s)
PERF_REFRESH_TICKS = max(1, round(500 / GUI_REFRESH_MS))
# Input level warning threshold. Music normally sits around -30..-10 dBFS;
# near the silence gate (SILENCE_RMS, -60 dBFS) kicks are ignored, so there is
# no beat phase or lock and the level meters stay at their floor.
QUIET_DBFS = -45.0


def _char_width(widget: QWidget, chars: int) -> int:
    """Pixel width of ``chars`` average characters in the widget's font (Tk ``width=``)."""
    return widget.fontMetrics().averageCharWidth() * chars


class FrequencyRangeSelector(LogRangeSelector):
    """Custom band picker: two log-scale sliders and an on/off switch.

    Calls ``on_change((low_hz, high_hz))`` when the band changes, or
    ``on_change(None)`` when it is switched off.
    """

    MIN_HZ = 20.0
    MAX_HZ = 20000.0
    MIN_RATIO = 1.1  # keep the band at least ~1/6 octave wide

    def __init__(
        self,
        on_change: Callable[[tuple[float, float] | None], None] | None = None,
        parent: QWidget | None = None,
    ):
        """Initialize the frequency range selector.

        Args:
            on_change: Callback with the new band, or None when disabled
            parent: Parent widget
        """
        super().__init__(
            self.MIN_HZ,
            self.MAX_HZ,
            min_ratio=self.MIN_RATIO,
            label="Track this band (Custom Band meter)",
            format_value=_format_hz,
            enabled=False,
            parent=parent,
        )
        # Defaults: the kick range, a common first choice (set before the
        # callback is attached, and while disabled, so nothing is notified)
        self.set_range(40.0, 120.0)
        self.on_change = on_change

    def get_band(self) -> tuple[float, float] | None:
        """The selected band, or None when the custom band is switched off."""
        return self.get_range()


def _format_hz(hz: float) -> str:
    return f"{hz / 1000:.1f} kHz" if hz >= 1000 else f"{hz:.0f} Hz"


class AudioInputSelector(QWidget):
    """Widget for selecting an audio input device."""

    def __init__(
        self,
        on_selection_change: Callable[[AudioDevice], None] | None = None,
        parent: QWidget | None = None,
    ):
        """Initialize the audio input selector.

        Args:
            on_selection_change: Callback when selection changes
            parent: Parent widget
        """
        super().__init__(parent)
        self.on_selection_change = on_selection_change
        self.selected_device: Optional[AudioDevice] = None

        # Title
        title = HeaderLabel("Audio Input")

        # Combo box - lists audio devices AND running applications' audio sessions
        self.devices = self._load_devices()
        self.device_names = [str(d) for d in self.devices]

        self.combo = QComboBox()
        self.combo.addItems(self.device_names)
        # Long device names must not widen the whole left panel
        self.combo.setSizeAdjustPolicy(QComboBox.SizeAdjustPolicy.AdjustToMinimumContentsLengthWithIcon)
        self.combo.setMinimumContentsLength(20)
        # activated = user selection only, like <<ComboboxSelected>>
        self.combo.activated.connect(self._on_selection)

        # Set default selection
        if self.devices:
            self.combo.setCurrentIndex(0)
            self.selected_device = self.devices[0]

        # Refresh button
        refresh_btn = QPushButton("🔄 Refresh")
        refresh_btn.setMinimumWidth(_char_width(refresh_btn, 12))
        refresh_btn.clicked.connect(lambda: self._refresh_devices())
        self.refresh_button = refresh_btn

        # Device info group
        info_frame = QGroupBox("Device Info")
        self.info_labels = {
            "channels": QLabel("Channels: -"),
            "sample_rate": QLabel("Sample Rate: -"),
            "type": QLabel("Type: -"),
        }
        vbox(*self.info_labels.values(), spacing=SPACE_XS, parent=info_frame)

        dropdown_row = hbox(QLabel("Device:"), self.combo, refresh_btn)
        dropdown_row.setStretch(1, 1)
        vbox(title, dropdown_row, info_frame, parent=self)

        # Update info for selected device
        self._update_device_info()

    def _load_devices(self) -> list[AudioDevice]:
        """List input devices, output loopbacks, then running applications."""
        return get_available_audio_devices() + get_loopback_devices() + get_running_applications()

    def _on_selection(self, index: int | None = None) -> None:
        """Handle device selection change."""
        index = self.combo.currentIndex()
        if 0 <= index < len(self.devices):
            self.selected_device = self.devices[index]
            self._update_device_info()
            if self.on_selection_change:
                self.on_selection_change(self.selected_device)

    def _update_device_info(self) -> None:
        """Update device info labels."""
        if self.selected_device:
            self.info_labels["channels"].setText(f"Channels: {self.selected_device.channels}")
            self.info_labels["sample_rate"].setText(f"Sample Rate: {self.selected_device.sample_rate} Hz")
            self.info_labels["type"].setText(f"Type: {self.selected_device.device_type.upper()}")

    def _refresh_devices(self) -> None:
        """Refresh the device list (audio devices + running applications)."""
        self.devices = self._load_devices()
        self.device_names = [str(d) for d in self.devices]
        self.combo.clear()
        self.combo.addItems(self.device_names)

        if self.devices:
            self.combo.setCurrentIndex(0)
            self.selected_device = self.devices[0]
            self._update_device_info()

    def get_selected_device(self) -> Optional[AudioDevice]:
        """Get the currently selected device.

        Returns:
            Selected AudioDevice or None
        """
        return self.selected_device


class AnalysisControlPanel(QWidget):
    """Control panel for analysis settings and pipeline control."""

    PERF_ROWS = {
        "profile": "Latency profile",
        "input": "Input level",
        "uptime": "Uptime",
        "load": "Real-time load",
        "backlog": "Backlog (max)",
        "age": "Audio age",
        "overflows": "Driver overflows",
        "jobs": "Jobs",
    }

    def __init__(
        self,
        on_start: Callable | None = None,
        on_stop: Callable | None = None,
        parent: QWidget | None = None,
    ):
        """Initialize the control panel.

        Args:
            on_start: Callback when Start is clicked
            on_stop: Callback when Stop is clicked
            parent: Parent widget
        """
        super().__init__(parent)
        self.on_start = on_start
        self.on_stop = on_stop
        self.pipeline_running = False

        # Title
        title = HeaderLabel("Analysis Control")

        # Status indicator
        self.status_label = QLabel("● Idle")
        set_role(self.status_label, "success")

        # Start button
        self.start_button = QPushButton("▶ Start Analysis")
        self.start_button.setMinimumWidth(_char_width(self.start_button, 20))
        self.start_button.clicked.connect(lambda: self._on_start_click())

        # Stop button
        self.stop_button = QPushButton("⏹ Stop Analysis")
        self.stop_button.setMinimumWidth(_char_width(self.stop_button, 20))
        self.stop_button.clicked.connect(lambda: self._on_stop_click())
        self.stop_button.setEnabled(False)

        # Performance info group (filled from AudioPipeline.stats())
        perf_frame = QGroupBox("Performance")
        self.perf_labels = {key: QLabel(f"{title_text}: -") for key, title_text in self.PERF_ROWS.items()}
        for label in self.perf_labels.values():
            label.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        vbox(*self.perf_labels.values(), spacing=2, parent=perf_frame)

        buttons = hbox(self.status_label, SPACE_SM, self.start_button, self.stop_button, None)
        vbox(title, buttons, perf_frame, parent=self)

    def _on_start_click(self) -> None:
        """Handle Start button click."""
        self.pipeline_running = True
        self.status_label.setText("● Running")
        set_role(self.status_label, "success")
        self.start_button.setEnabled(False)
        self.stop_button.setEnabled(True)

        if self.on_start:
            self.on_start()

    def _on_stop_click(self) -> None:
        """Handle Stop button click."""
        self.pipeline_running = False
        self.status_label.setText("● Idle")
        set_role(self.status_label, "warning")
        self.start_button.setEnabled(True)
        self.stop_button.setEnabled(False)

        if self.on_stop:
            self.on_stop()

    def update_performance(self, stats: dict) -> None:
        """Show a snapshot from :meth:`AudioPipeline.stats`."""
        load = stats["load"]
        overflows = stats["overflows"]
        jobs = "  ".join(
            f"{name} {job['last_compute_s'] * 1000:.0f}ms" + (f" ({job['skipped']} skipped)" if job["skipped"] else "")
            for name, job in stats["jobs"].items() if job["runs"]
        )
        hops = f"{stats['hops_processed']} hops"
        if stats["hops_skipped"]:
            hops += f", {stats['hops_skipped']} skipped"
        input_dbfs = stats["input_dbfs"]
        input_note = "  (very quiet: is the music reaching this input?)" if input_dbfs < QUIET_DBFS else ""
        profile = f"{stats['latency_profile']}  (block {stats['block_size'] or '-'}, hop {stats['hop_size']}"
        extras = [name for name, on in (("WASAPI exclusive", stats["wasapi_exclusive"]),
                                         ("boosted", stats["realtime_boost"])) if on]
        profile += "".join(f", {extra}" for extra in extras) + ")"
        rows = {
            "profile": profile,
            "input": f"{input_dbfs:.0f} dBFS{input_note}",
            "uptime": f"{stats['uptime_s']:.0f} s  ({hops})",
            "load": f"{load * 100:.1f}% of real time" + ("  (too slow!)" if load > 0.8 else ""),
            "backlog": f"{stats['backlog_s'] * 1000:.0f} ms  ({stats['max_backlog_s'] * 1000:.0f} ms)",
            "age": f"{stats['audio_age_s'] * 1000:.0f} ms",
            "overflows": "-" if overflows is None else str(overflows),
            "jobs": jobs or "waiting for audio",
        }
        for key, text in rows.items():
            self.perf_labels[key].setText(f"{self.PERF_ROWS[key]}: {text}")
        input_role = "danger" if input_note else None
        if self.perf_labels["input"].property("role") != input_role:
            set_role(self.perf_labels["input"], input_role)


class LocalApiPanel(QWidget):
    """Toggle for the local HTTP/WebSocket API - independent of analysis start/stop.

    Other local apps can read the same analysis data the GUI displays,
    whether or not the audio pipeline itself is currently running.
    """

    def __init__(
        self,
        on_toggle: Callable[[bool], str | None] | None = None,
        host: str = API_HOST,
        port: int = API_PORT,
        parent: QWidget | None = None,
    ):
        """Initialize the local API panel.

        Args:
            on_toggle: Callback(enabled) -> error message, or None on success
            host: API host to display
            port: API port to display
            parent: Parent widget
        """
        super().__init__(parent)
        self.on_toggle = on_toggle
        self.host = host
        self.port = port

        title = HeaderLabel("Local API")

        self.checkbox = QCheckBox("Enable Local API")
        self.checkbox.toggled.connect(lambda _checked: self._on_toggle())

        self.status_label = QLabel("Disabled")
        set_role(self.status_label, "dim")

        self.url_label = QLabel(f"http://{host}:{port}  (GET /features, /features/bpm, WS /ws)")
        set_role(self.url_label, "dim")
        self.url_label.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)

        vbox(title, hbox(self.checkbox, SPACE_SM, self.status_label, None), self.url_label, parent=self)

    def _on_toggle(self) -> None:
        enabled = self.checkbox.isChecked()
        error = self.on_toggle(enabled) if self.on_toggle else None
        if error:
            # Revert the tick without calling back (like setting the Tk variable)
            self.checkbox.blockSignals(True)
            self.checkbox.setChecked(not enabled)
            self.checkbox.blockSignals(False)
            self.status_label.setText(f"Error: {error}")
            set_role(self.status_label, "danger")
            return
        if enabled:
            self.status_label.setText(f"Running on {self.host}:{self.port}")
            set_role(self.status_label, "success")
        else:
            self.status_label.setText("Disabled")
            set_role(self.status_label, "dim")


class AudioAnalysisGUI(QMainWindow):
    """Main GUI application for audio analysis."""

    def __init__(self):
        """Initialize the main GUI window (create the QApplication and apply_theme first)."""
        super().__init__()

        self.setWindowTitle("Audio Analysis Monitor - MoshPro")
        self.resize(1400, 900)
        self.setMinimumSize(1000, 700)

        # Left panel (controls)
        # Audio input selector
        self.audio_selector = AudioInputSelector(on_selection_change=self._on_audio_device_change)

        # Frequency range selector
        freq_frame = QGroupBox("Custom Frequency Range")
        self.freq_range_selector = FrequencyRangeSelector(on_change=self._on_custom_band_change)
        vbox(self.freq_range_selector, parent=freq_frame)

        # Control panel
        self.control_panel = AnalysisControlPanel(
            on_start=self._on_start_analysis,
            on_stop=self._on_stop_analysis,
        )

        # Local API toggle (independent of analysis start/stop)
        self.api_panel = LocalApiPanel(on_toggle=self._on_toggle_api)

        left_panel = QWidget()
        vbox(self.audio_selector, freq_frame, self.control_panel, self.api_panel, None,
             spacing=SPACE_SM + 2, parent=left_panel)

        # Right panel (analysis results)
        # Metrics display (real-time metrics)
        self.metrics_display = RealTimeMetricsDisplay()

        # Analysis logger (latency log)
        self.analysis_logger = AnalysisLogger()

        right_panel = QWidget()
        right_layout = vbox(self.metrics_display, self.analysis_logger, spacing=SPACE_XS, parent=right_panel)
        right_layout.setStretch(0, 1)
        right_layout.setStretch(1, 2)

        # Main container: title over the two panels
        panels = hbox(left_panel, right_panel, spacing=SPACE_SM)
        panels.setStretch(0, 3)
        panels.setStretch(1, 5)
        main_frame = QWidget()
        main_layout = vbox(title_label("🎵 Real-Time Audio Analysis Pipeline"), panels,
                           spacing=SPACE_SM + 2, margins=SPACE_SM, parent=main_frame)
        main_layout.setStretch(1, 1)
        self.setCentralWidget(main_frame)

        # Pipeline state
        self.pipeline: Optional[AudioPipeline] = None
        self.pipeline_thread: Optional[Thread] = None
        self.selected_device: Optional[AudioDevice] = None

        # Start the BPM/key worker processes now: their first-time startup
        # (librosa import) then overlaps with the user picking a device.
        if JOBS_USE_PROCESSES:
            prewarm_job_processes()
        # Windows timers can't fire faster than ~16 ms without it
        if HIGH_RES_TIMER:
            enable_high_resolution_timer()

        # Persistent feature cache: outlives individual pipeline start/stop
        # cycles so the local API can keep serving the latest data regardless
        # of whether analysis is currently running.
        self.feature_cache = FeatureCache()
        self.api_server = AnalysisAPIServer(self.feature_cache)

        # Feature tracking
        self.last_fast_features: Optional[FastFeatures] = None
        self.last_medium_features: Optional[MediumFeatures] = None
        self.last_slow_features: Optional[SlowFeatures] = None
        self.last_bpm_estimates: dict = {}

        # Work posted by pipeline threads, run on the GUI thread by the
        # periodic update loop (Qt widgets must only be touched from there)
        self._ui_queue: queue.SimpleQueue[Callable[[], None]] = queue.SimpleQueue()
        self.event_count = 0
        self._perf_tick = 0

        # Periodic refresh: single-shot timer re-armed after each update, so
        # the period is GUI_REFRESH_MS after the work like Tk's after() loop
        self._refresh_timer = QTimer(self)
        self._refresh_timer.setSingleShot(True)
        self._refresh_timer.setTimerType(Qt.TimerType.PreciseTimer)
        self._refresh_timer.timeout.connect(self._update_metrics_display)

        # Start periodic metrics update
        self._update_metrics_display()

    def _on_toggle_api(self, enabled: bool) -> Optional[str]:
        """Start or stop the local API server.
        
        Args:
            enabled: True to start the server, False to stop it
            
        Returns:
            An error message on failure, or None on success
        """
        try:
            if enabled:
                self.api_server.start()
            else:
                self.api_server.stop()
            return None
        except Exception as e:
            logger.error(f"Error toggling local API: {e}")
            return str(e)
    
    def _on_custom_band_change(self, band: tuple[float, float] | None) -> None:
        """Apply the custom band to the running pipeline (the next start uses it too)."""
        if self.pipeline is not None:
            self.pipeline.set_custom_band(*(band or (None, None)))

    def _on_audio_device_change(self, device: AudioDevice) -> None:
        """Handle audio device selection change.
        
        Args:
            device: The selected AudioDevice
        """
        self.selected_device = device
        self.analysis_logger.log_result(
            operation="Device Changed",
            value=device.device_id,
            latency_ms=0.0,
            frequency_range="--",
        )
    
    def _on_start_analysis(self) -> None:
        """Start the audio analysis pipeline."""
        if not self.selected_device:
            logger.error("No audio device selected")
            return
        
        try:
            # Create audio source: a running application uses whole-system
            # loopback (see ApplicationAudioSource), everything else is a
            # regular input/loopback device.
            if self.selected_device.device_type == "application":
                audio_source = ApplicationAudioSource(
                    application_name=self.selected_device.application_name,
                    sample_rate=self.selected_device.sample_rate,
                    block_size=AUDIO_BLOCK_SIZE,
                )
            elif self.selected_device.loopback_speaker is not None:
                audio_source = SystemLoopbackSource(
                    speaker=self.selected_device.loopback_speaker,
                    sample_rate=self.selected_device.sample_rate,
                    block_size=AUDIO_BLOCK_SIZE,
                )
            else:
                audio_source = AudioInputSource(
                    device=self.selected_device.device_id,
                    sample_rate=self.selected_device.sample_rate,
                    channels=max(1, min(2, self.selected_device.channels)),
                    block_size=AUDIO_BLOCK_SIZE,
                )
            
            # Create pipeline (shares the persistent feature_cache so the
            # local API keeps serving data across start/stop cycles)
            self.pipeline = AudioPipeline(
                audio_source=lambda: audio_source,
                sample_rate=self.selected_device.sample_rate,
                event_callback=self._on_pipeline_event,
                feature_cache=self.feature_cache,
                custom_band_hz=self.freq_range_selector.get_band(),
            )
            
            # Start pipeline in separate thread
            self.pipeline_thread = Thread(target=self._run_pipeline, daemon=True)
            self.pipeline_thread.start()
            
            self.analysis_logger.log_result(
                operation="Pipeline Started",
                value=1.0,
                latency_ms=0.0,
                frequency_range="--",
            )
            
        except Exception as e:
            logger.error(f"Error starting analysis: {e}")
            self.analysis_logger.log_result(
                operation="Pipeline Error",
                value=0.0,
                latency_ms=0.0,
                frequency_range="--",
            )
            self.control_panel._on_stop_click()
    
    def _run_pipeline(self) -> None:
        """Run the pipeline (called in separate thread)."""
        pipeline = self.pipeline
        try:
            pipeline.start()
            pipeline.wait()
        except Exception as e:
            logger.error(f"Pipeline error: {e}")
        finally:
            # Reset the controls on the GUI thread, unless the user already
            # stopped (or restarted) analysis
            def on_ended() -> None:
                if self.pipeline is pipeline:
                    self.control_panel._on_stop_click()
            self._ui_queue.put(on_ended)
    
    def _on_stop_analysis(self) -> None:
        """Stop the audio analysis pipeline."""
        if self.pipeline:
            self.pipeline.stop()
            self.pipeline = None
            
            self.analysis_logger.log_result(
                operation="Pipeline Stopped",
                value=0.0,
                latency_ms=0.0,
                frequency_range="--",
            )
    
    def _update_metrics_display(self) -> None:
        """Periodically update metrics display with latest features from pipeline."""
        self._drain_ui_queue()
        if self.pipeline and self.pipeline.is_running():
            # Get latest features from pipeline cache (thread-safe)
            fast, medium, slow = self.pipeline.feature_cache.get_all()
            
            if fast or medium or slow:
                self.last_fast_features = fast
                self.last_medium_features = medium
                self.last_slow_features = slow
            
            bpm_estimates = self.pipeline.feature_cache.get_bpm_estimates()
            if bpm_estimates:
                self.last_bpm_estimates = bpm_estimates

            self._perf_tick = (self._perf_tick + 1) % PERF_REFRESH_TICKS
            if self._perf_tick == 0:
                self.control_panel.update_performance(self.pipeline.stats())
        
        # Update the metrics display
        self.metrics_display.update_features(
            self.last_fast_features,
            self.last_medium_features,
            self.last_slow_features,
        )
        self.metrics_display.update_bpm_estimates(self.last_bpm_estimates)
        
        # Schedule next update (MOSHPRO_GUI_REFRESH_MS, from the latency profile)
        self._refresh_timer.start(GUI_REFRESH_MS)
    
    def _drain_ui_queue(self) -> None:
        """Run work posted by pipeline threads (on the GUI thread)."""
        while True:
            try:
                task = self._ui_queue.get_nowait()
            except queue.Empty:
                return
            try:
                task()
            except Exception:  # noqa: BLE001 - keep the update loop alive
                logger.exception("UI task failed")
    
    def _on_pipeline_event(self, event_type: str, data: dict) -> None:
        """Handle events from the pipeline (called from the real-time thread).
        
        Args:
            event_type: Type of event
            data: Event data dictionary
        """
        def log() -> None:
            self.event_count += 1
            self.analysis_logger.log_event(event_type, data)
        self._ui_queue.put(log)


def launch_gui() -> None:
    """Launch the audio analysis GUI application."""
    app = QApplication.instance() or QApplication(sys.argv)
    apply_theme(app)
    window = AudioAnalysisGUI()
    window.show()
    app.exec()


if __name__ == "__main__":
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
    )
    launch_gui()
