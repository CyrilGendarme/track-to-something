"""Main window offscreen, with audio devices, pipeline, job processes and API server stubbed.

Nothing here opens an audio device, a socket or a worker process.
"""

from __future__ import annotations

import threading
import time

import pytest

from src.gui.audio_devices import AudioDevice

DEVICES = [
    AudioDevice(device_id=3, name="Line In", channels=2, sample_rate=48000, device_type="input", host_api="MME"),
    AudioDevice(device_id=7, name="USB Mixer", channels=4, sample_rate=44100, device_type="input"),
]

STATS = {
    "latency_profile": "balanced", "block_size": 256, "hop_size": 128, "wasapi_exclusive": False,
    "realtime_boost": True, "input_dbfs": -60.0, "uptime_s": 12.0, "hops_processed": 4500,
    "hops_skipped": 0, "load": 0.12, "backlog_s": 0.004, "max_backlog_s": 0.02, "audio_age_s": 0.011,
    "overflows": None, "jobs": {"bpm": {"runs": 3, "last_compute_s": 0.05, "skipped": 1}},
}


class FakeServer:
    def __init__(self, feature_cache, *args, **kwargs) -> None:
        self.fail_with: str | None = None
        self.running = False

    def start(self) -> None:
        if self.fail_with:
            raise OSError(self.fail_with)
        self.running = True

    def stop(self) -> None:
        self.running = False


class FakePipeline:
    """Runs in the GUI's pipeline thread and posts events from it, like the real one."""

    instances: list["FakePipeline"] = []

    def __init__(self, audio_source, sample_rate, event_callback, feature_cache, custom_band_hz) -> None:
        self.event_callback = event_callback
        self.feature_cache = feature_cache
        self.custom_band_hz = custom_band_hz
        self.bands: list = []
        self._stopped = threading.Event()
        self.event_thread: str | None = None
        FakePipeline.instances.append(self)

    def start(self) -> None:
        self.event_thread = threading.current_thread().name
        self.event_callback("beat_detected", {"bpm": 128.0})

    def wait(self) -> None:
        self._stopped.wait(5)

    def stop(self) -> None:
        self._stopped.set()

    def is_running(self) -> bool:
        return not self._stopped.is_set()

    def stats(self) -> dict:
        return STATS

    def set_custom_band(self, low, high) -> None:
        self.bands.append((low, high))


def stub_gui(monkeypatch) -> None:
    """Replace everything in main_gui that touches hardware, processes or the network."""
    from src.gui import main_gui

    monkeypatch.setattr(main_gui, "get_available_audio_devices", lambda: list(DEVICES))
    monkeypatch.setattr(main_gui, "get_loopback_devices", lambda: [])
    monkeypatch.setattr(main_gui, "get_running_applications", lambda: [])
    monkeypatch.setattr(main_gui, "prewarm_job_processes", lambda: None)
    monkeypatch.setattr(main_gui, "enable_high_resolution_timer", lambda: None)
    monkeypatch.setattr(main_gui, "AnalysisAPIServer", FakeServer)
    monkeypatch.setattr(main_gui, "AudioPipeline", FakePipeline)
    monkeypatch.setattr(main_gui, "AudioInputSource", lambda **kwargs: ("fake source", kwargs))


@pytest.fixture
def window(qapp, monkeypatch):
    stub_gui(monkeypatch)
    FakePipeline.instances.clear()
    from src.gui.main_gui import AudioAnalysisGUI

    gui = AudioAnalysisGUI()
    gui.show()
    qapp.processEvents()
    yield gui
    if gui.pipeline:
        gui.pipeline.stop()
    gui.close()
    gui.deleteLater()
    qapp.processEvents()


def _pump(qapp, until, timeout: float = 3.0) -> None:
    deadline = time.monotonic() + timeout
    while not until() and time.monotonic() < deadline:
        qapp.processEvents()
        time.sleep(0.01)


def test_window_builds_with_all_panels(window) -> None:
    assert window.windowTitle() == "Audio Analysis Monitor - MoshPro"
    assert window.audio_selector.combo.count() == len(DEVICES)
    assert window.audio_selector.info_labels["type"].text() == "Type: INPUT"
    assert window.control_panel.stop_button.isEnabled() is False
    assert window._refresh_timer.isActive()  # the periodic refresh loop is armed
    assert "Time" in window.analysis_logger.header_view.get_text()


def test_device_selection_logs_and_updates_info(window, qapp) -> None:
    selector = window.audio_selector
    selector.combo.setCurrentIndex(1)
    selector.combo.activated.emit(1)
    assert window.selected_device is DEVICES[1]
    assert selector.info_labels["channels"].text() == "Channels: 4"
    assert "Device Changed" in window.analysis_logger.log_view.get_text()


def test_custom_band_selector_semantics(window) -> None:
    selector = window.freq_range_selector
    assert selector.get_band() is None
    low, high = selector.get_values()
    assert round(low) == 40 and round(high) == 120
    assert selector.min_label.text() == "40 Hz" and selector.max_label.text() == "120 Hz"
    seen: list = []
    selector.on_change = seen.append
    selector.set_enabled(True)
    selector.set_range(2000, 5000)
    selector.set_enabled(False)
    assert seen[0] == pytest.approx((low, high))
    assert seen[1] == pytest.approx((2000, 5000))
    assert seen[-1] is None
    assert selector.max_label.text() == "5.0 kHz"


def test_start_stop_with_worker_thread_events(window, qapp) -> None:
    window.audio_selector.combo.activated.emit(0)
    window.freq_range_selector.set_enabled(True)
    window.control_panel.start_button.click()
    assert window.control_panel.status_label.text() == "● Running"
    pipeline = FakePipeline.instances[-1]
    assert pipeline.custom_band_hz == pytest.approx((40, 120), rel=0.01)

    # The event is posted from the pipeline thread and shown by the refresh loop
    _pump(qapp, lambda: window.event_count >= 1)
    assert pipeline.event_thread != threading.main_thread().name
    assert ">>> EVENT: beat_detected" in window.analysis_logger.log_view.get_text()

    # Performance panel refreshes every PERF_REFRESH_TICKS updates
    _pump(qapp, lambda: "balanced" in window.control_panel.perf_labels["profile"].text())
    assert "very quiet" in window.control_panel.perf_labels["input"].text()
    assert window.control_panel.perf_labels["input"].property("role") == "danger"

    # Band changes go to the running pipeline
    window.freq_range_selector.set_range(100, 200)
    assert pipeline.bands[-1] == pytest.approx((100, 200))

    window.control_panel.stop_button.click()
    assert window.pipeline is None
    assert window.control_panel.start_button.isEnabled()
    assert "Pipeline Stopped" in window.analysis_logger.log_view.get_text()


def test_pipeline_end_resets_controls_from_thread(window, qapp) -> None:
    window.audio_selector.combo.activated.emit(0)
    window.control_panel.start_button.click()
    window.pipeline.stop()  # pipeline ends on its own (e.g. device lost)
    _pump(qapp, lambda: window.control_panel.start_button.isEnabled())
    assert window.control_panel.status_label.text() == "● Idle"


def test_api_toggle_success_and_error(window) -> None:
    panel = window.api_panel
    panel.checkbox.setChecked(True)
    assert window.api_server.running
    assert panel.status_label.text().startswith("Running on")
    panel.checkbox.setChecked(False)
    assert panel.status_label.text() == "Disabled"

    window.api_server.fail_with = "port in use"
    panel.checkbox.setChecked(True)
    assert panel.checkbox.isChecked() is False  # reverted
    assert panel.status_label.text() == "Error: port in use"
    assert panel.status_label.property("role") == "danger"


def test_logger_pause_clear_and_levels(window) -> None:
    log = window.analysis_logger
    log.log_result("Slow op", 1.0, 40.0)
    log.pause_button.click()
    assert log.pause_button.text() == "Resume"
    log.log_result("Ignored", 1.0, 1.0)
    log.pause_button.click()
    assert "Ignored" not in log.log_view.get_text()
    assert "Slow op" in log.log_view.get_text()
    log.clear_button.click()
    assert log.log_view.get_text() == "" and not log.entries
    assert "Frequency Range" in log.header_view.get_text()  # header survives a clear


def test_logger_trims_to_max_entries(qapp) -> None:
    from src.gui.analysis_logger import AnalysisLogger

    log = AnalysisLogger(max_entries=5)
    for i in range(12):
        log.log_result(f"op{i}", float(i), 1.0)
    lines = log.log_view.get_text().splitlines()
    assert len(lines) == 5 and lines[-1].split("]")[1].strip().startswith("op11")
    assert len(log.entries) == 5
    log.deleteLater()
