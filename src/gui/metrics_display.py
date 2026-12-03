"""Real-time metrics display widget for audio analysis."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Optional
import threading

from PyQt6.QtWidgets import QHBoxLayout, QLabel, QProgressBar, QTabWidget, QWidget

from src.analysis.tiers.features import FastFeatures, MediumFeatures, SlowFeatures
from src.analysis.bpm_detectors import BPMEstimate, consensus_bpm
from qt_ui_kit import ScrollableFrame, call_in_ui, set_role, vbox
from qt_ui_kit.theme import ACCENT_TEXT, FG_BRIGHT, FONT_BOLD, FONT_MONO, SPACE_SM, font

# Live values use the kit's monospace font so digits stay aligned; the
# consensus BPM is one size larger and bold.
FONT_VALUE = FONT_MONO
FONT_CONSENSUS = (FONT_MONO[0], FONT_MONO[1] + 1, "bold")

logger = logging.getLogger(__name__)


def _chars(widget: QWidget, count: int) -> int:
    """Pixel width of ``count`` average characters in the widget's font (Tk ``width=``)."""
    return widget.fontMetrics().averageCharWidth() * count


def _value_label(text: str, font_spec: tuple, colour: str, min_chars: int) -> QLabel:
    """Live value label: fixed font and colour, at least ``min_chars`` wide (grows, never truncates)."""
    label = QLabel(text)
    label.setFont(font(font_spec))
    label.setStyleSheet(f"color: {colour};")
    label.setMinimumWidth(_chars(label, min_chars))
    return label


def _meter(width: int) -> QProgressBar:
    """Thin 0-100 bar (ttk.Progressbar)."""
    bar = QProgressBar()
    bar.setRange(0, 100)
    bar.setValue(0)
    bar.setTextVisible(False)
    bar.setFixedWidth(width)
    return bar

# Human-friendly labels for each BPM detector method (see src/analysis/bpm_detectors.py)
BPM_METHOD_LABELS: dict[str, str] = {
    "dynamic_kick_band": "Dynamic Kick Band Autocorr",
    "comb_filter_bank": "Comb Filter Bank",
    "librosa_beat_track": "Librosa Beat Track",
}


@dataclass
class MetricField:
    """Definition of a metric field to display."""
    label: str
    key: str
    category: str  # "fast", "medium", "slow"
    format_str: str = "{:.2f}"
    unit: str = ""
    show_bar: bool = False  # Show progress bar
    bar_max: float = 1.0


class RealTimeMetricsDisplay(QWidget):
    """Display panel showing real-time audio analysis metrics."""
    
    def __init__(self, parent: QWidget | None = None):
        """Initialize metrics display.
        
        Args:
            parent: Parent widget
        """
        super().__init__(parent)
        
        self.fast_features: Optional[FastFeatures] = None
        self.medium_features: Optional[MediumFeatures] = None
        self.slow_features: Optional[SlowFeatures] = None
        self.bpm_estimates: dict[str, BPMEstimate] = {}
        self.lock = threading.Lock()
        
        # Track last BPM to avoid logging every update
        self.last_bpm_value: Optional[float] = None
        
        # Initialize widget references FIRST (before tab creation)
        self.value_labels: dict[str, QLabel] = {}
        self.progress_bars: dict[str, QProgressBar] = {}
        self.bool_indicators: dict[str, QWidget] = {}
        
        # Per-method BPM rows, created lazily as methods are first reported
        self.bpm_rows_frame: Optional[ScrollableFrame] = None
        self.bpm_value_labels: dict[str, QLabel] = {}
        self.bpm_conf_bars: dict[str, QProgressBar] = {}
        self.bpm_consensus_label: Optional[QLabel] = None
        
        # Define all metrics to display
        self.metrics = {
            # FAST TIER (every hop)
            "fast_raw_energy": MetricField("Raw Energy", "raw_energy", "fast", "{:.3f}", "", True, 1.0),
            "fast_onset_strength": MetricField("Onset Strength", "onset_strength", "fast", "{:.3f}", "", True, 1.0),
            "fast_peak_strength": MetricField("Kick Strength", "percussive_peak_strength", "fast", "{:.3f}", "", True, 1.0),
            "fast_beat_phase": MetricField("Beat Phase", "beat_phase", "fast", "{:.2f}", "", True, 1.0),
            "fast_beat_lock": MetricField("Beat Lock", "beat_confidence", "fast", "{:.2f}", "", True, 1.0),
            "fast_tempo": MetricField("Tracked Tempo", "tempo_bpm", "fast", "{:.1f}", " BPM"),
            "fast_beat_count": MetricField("Beats", "beat_count", "fast", "{:d}", ""),
            "fast_audio_age": MetricField("Audio Age (s)", "audio_age_s", "fast", "{:.3f}", ""),
            
            # MEDIUM TIER (every hop, smoothed)
            "medium_bass": MetricField("Bass Energy", "bass_energy", "medium", "{:.3f}", "", True, 1.0),
            "medium_mid": MetricField("Mid Energy", "mid_energy", "medium", "{:.3f}", "", True, 1.0),
            "medium_high": MetricField("High Energy", "high_energy", "medium", "{:.3f}", "", True, 1.0),
            "medium_bass_delta": MetricField("Bass Delta", "bass_energy_delta", "medium", "{:+.3f}", ""),
            "medium_custom": MetricField("Custom Band", "custom_energy", "medium", "{:.3f}", "", True, 1.0),
            
            # SLOW TIER (background jobs)
            "slow_amplitude": MetricField("Amplitude", "overall_amplitude", "slow", "{:.3f}", "", True, 1.0),
            "slow_rms": MetricField("RMS", "rms", "slow", "{:.3f}", "", True, 1.0),
            "slow_peak": MetricField("Peak", "peak", "slow", "{:.3f}", "", True, 1.0),
            "slow_density_bass": MetricField("Bass Density", "spectral_density_low", "slow", "{:.3f}", ""),
            "slow_density_mid": MetricField("Mid Density", "spectral_density_mid", "slow", "{:.3f}", ""),
            "slow_density_high": MetricField("High Density", "spectral_density_high", "slow", "{:.3f}", ""),
            "slow_key": MetricField("Detected Key", "detected_key", "slow", "{}", ""),
            "slow_key_conf": MetricField("Key Confidence", "key_confidence", "slow", "{:.3f}", "", True, 1.0),
            "slow_bpm": MetricField("Estimated BPM", "estimated_bpm", "slow", "{:.1f}", ""),
            "slow_beat_stability": MetricField("Beat Stability", "beat_stability", "slow", "{:.3f}", "", True, 1.0),
            "slow_energy_trend": MetricField("Energy Trend", "energy_trend", "slow", "{:+.3f}", ""),
            "slow_avg_energy": MetricField("Avg Energy", "average_energy", "slow", "{:.3f}", "", True, 1.0),
            "slow_energy_var": MetricField("Energy Variance", "energy_variance", "slow", "{:.3f}", ""),
        }
        
        # Create notebook with tabs for each tier
        self.notebook = QTabWidget()
        vbox(self.notebook, parent=self)
        
        # Create tabs
        self.tabs = {}
        for tier in ["fast", "medium", "slow"]:
            tab = self._create_tier_tab(tier)
            self.tabs[tier] = tab
            self.notebook.addTab(tab, tier.upper())
        
        # Dedicated tab showing every BPM detection method side by side
        bpm_tab = self._create_bpm_tab()
        self.tabs["bpm"] = bpm_tab
        self.notebook.addTab(bpm_tab, "BPM METHODS")

        # Every widget change costs a Windows repaint (at 125 Hz, ~30 changing
        # widgets tripled the refresh period), so only the visible tab is
        # updated, and only widgets whose shown value actually changed.
        self._shown: dict[tuple[int, str], object] = {}
        self.notebook.currentChanged.connect(lambda _index: self._refresh_visible_tab())

    def _visible_tab(self) -> str | None:
        selected = self.notebook.currentWidget()
        return next((name for name, tab in self.tabs.items() if tab is selected), None)

    def _refresh_visible_tab(self) -> None:
        self._update_display()
        self._update_bpm_display()

    def _set(self, widget: QWidget, setter: str, value: object) -> None:
        """``widget.<setter>(value)`` (e.g. setText, setValue), skipped when it already shows that value."""
        key = (id(widget), setter)
        if self._shown.get(key) != value:
            self._shown[key] = value
            getattr(widget, setter)(value)

    def _create_bpm_tab(self) -> ScrollableFrame:
        """Create the tab listing each BPM detection method's estimate.
        
        Rows are created lazily per-method the first time a result for that
        method is received (see ``update_bpm_estimates``), since which
        optional detectors (aubio/madmom/essentia) are available isn't known
        until the first analysis pass completes.
        """
        tab_frame = ScrollableFrame(padding=SPACE_SM, spacing=SPACE_SM)
        
        # Consensus row (confidence-weighted average of all methods) up top.
        # Its value label only has a minimum width, so "(conf 0.80)" is never cut.
        name_label = QLabel("Consensus BPM:")
        name_label.setFont(font(FONT_BOLD))
        name_label.setFixedWidth(_chars(name_label, 28))
        self.bpm_consensus_label = _value_label("—", FONT_CONSENSUS, FG_BRIGHT, 20)
        consensus_row = QHBoxLayout()
        consensus_row.setSpacing(10)
        consensus_row.addWidget(name_label)
        consensus_row.addWidget(self.bpm_consensus_label, 1)
        tab_frame.get_layout().addLayout(consensus_row)
        tab_frame.get_layout().addSpacing(SPACE_SM)
        
        self.bpm_rows_frame = tab_frame
        
        return tab_frame
    
    def _ensure_bpm_row(self, method: str) -> None:
        """Create the display row for ``method`` the first time it's seen."""
        if method in self.bpm_value_labels or self.bpm_rows_frame is None:
            return
        
        label_text = BPM_METHOD_LABELS.get(method, method.replace("_", " ").title())
        name_label = QLabel(label_text + ":")
        name_label.setFixedWidth(_chars(name_label, 28))
        
        confidence_bar = _meter(100)
        self.bpm_conf_bars[method] = confidence_bar
        
        value_label = _value_label("—", FONT_VALUE, ACCENT_TEXT, 22)
        self.bpm_value_labels[method] = value_label

        row = QHBoxLayout()
        row.setSpacing(10)
        row.addWidget(name_label)
        row.addWidget(confidence_bar)
        row.addWidget(value_label, 1)
        self.bpm_rows_frame.get_layout().addLayout(row)
    
    def update_bpm_estimates(self, estimates: dict[str, BPMEstimate]) -> None:
        """Update displayed values with the latest per-method BPM estimates.
        
        Args:
            estimates: {method_name: BPMEstimate}, as produced by
                ``MultiMethodBPMAnalyzer.analyze``.
        """
        with self.lock:
            self.bpm_estimates = estimates
        call_in_ui(self._update_bpm_display)
    
    def _update_bpm_display(self) -> None:
        """Update the BPM methods tab (called on main thread)."""
        with self.lock:
            estimates = dict(self.bpm_estimates)
        
        if not estimates or self._visible_tab() != "bpm":
            return

        for method, estimate in estimates.items():
            self._ensure_bpm_row(method)
            value_label = self.bpm_value_labels.get(method)
            conf_bar = self.bpm_conf_bars.get(method)
            
            if not estimate.available:
                text = "N/A (not installed)"
            elif estimate.bpm is None:
                text = f"— ({estimate.error})" if estimate.error else "—"
            else:
                text = f"{estimate.bpm:6.1f} BPM  (conf {estimate.confidence:.2f})"
            
            if value_label is not None:
                self._set(value_label, "setText", text)
            if conf_bar is not None:
                self._set(conf_bar, "setValue", round(estimate.confidence * 100) if estimate.available else 0)

        if self.bpm_consensus_label is not None:
            bpm, confidence = consensus_bpm(estimates)
            text = "—" if bpm is None else f"{bpm:6.1f} BPM  (conf {confidence:.2f})"
            self._set(self.bpm_consensus_label, "setText", text)
    
    def _create_tier_tab(self, tier: str) -> ScrollableFrame:
        """Create a tab for displaying metrics from one tier.
        
        Args:
            tier: "fast", "medium", or "slow"
            
        Returns:
            Frame containing the tier metrics
        """
        tab_frame = ScrollableFrame(padding=SPACE_SM, spacing=SPACE_SM)
        
        # Get metrics for this tier
        tier_metrics = {k: v for k, v in self.metrics.items() if v.category == tier}
        
        # Create metric rows
        for metric_key, metric_def in tier_metrics.items():
            self._create_metric_row(tab_frame, metric_key, metric_def)
        
        return tab_frame
    
    def _create_metric_row(self, parent: ScrollableFrame, metric_key: str, metric_def: MetricField) -> None:
        """Create a row displaying one metric.
        
        Args:
            parent: Tab page (its layout gets the row)
            metric_key: Key for this metric
            metric_def: MetricField definition
        """
        row = QHBoxLayout()
        row.setSpacing(10)

        # Label (left)
        label = QLabel(metric_def.label + ":")
        label.setFixedWidth(_chars(label, 20))
        row.addWidget(label)

        # Progress bar (if enabled)
        if metric_def.show_bar:
            progress = _meter(150)
            row.addWidget(progress)
            self.progress_bars[metric_key] = progress

        # Value label
        value_label = _value_label("—", FONT_VALUE, ACCENT_TEXT, 15)
        row.addWidget(value_label)
        self.value_labels[metric_key] = value_label

        # Unit label
        if metric_def.unit:
            unit_label = QLabel(metric_def.unit)
            set_role(unit_label, "dim")
            row.addWidget(unit_label)

        row.addStretch(1)
        parent.get_layout().addLayout(row)
    
    def update_features(self, fast: Optional[FastFeatures], medium: Optional[MediumFeatures], slow: Optional[SlowFeatures]) -> None:
        """Update displayed metrics with new feature data.
        
        Args:
            fast: FastFeatures or None
            medium: MediumFeatures or None
            slow: SlowFeatures or None
        """
        with self.lock:
            self.fast_features = fast
            self.medium_features = medium
            self.slow_features = slow
        
        # Schedule GUI update on main thread
        call_in_ui(self._update_display)
    
    def _update_display(self) -> None:
        """Update all displayed values (called on main thread)."""
        with self.lock:
            fast = self.fast_features
            medium = self.medium_features
            slow = self.slow_features
        
        if not (fast or medium or slow):
            return

        visible = self._visible_tab()
        for metric_key, metric_def in self.metrics.items():
            if metric_def.category == visible:
                self._update_metric_display(metric_key, metric_def, fast, medium, slow)
    
    def _update_metric_display(
        self,
        metric_key: str,
        metric_def: MetricField,
        fast: Optional[FastFeatures],
        medium: Optional[MediumFeatures],
        slow: Optional[SlowFeatures],
    ) -> None:
        """Update display for a single metric.
        
        Args:
            metric_key: Key for this metric
            metric_def: MetricField definition
            fast: FastFeatures or None
            medium: MediumFeatures or None
            slow: SlowFeatures or None
        """
        # Select feature set
        features = None
        if metric_def.category == "fast" and fast:
            features = fast
        elif metric_def.category == "medium" and medium:
            features = medium
        elif metric_def.category == "slow" and slow:
            features = slow
        
        if features is None:
            return
        
        # Get value
        try:
            value = getattr(features, metric_def.key)
        except AttributeError:
            if metric_key == "slow_bpm":
                logger.warning(f"[GUI] BPM: slow features missing attribute '{metric_def.key}'")
            return
        
        # Debug log for BPM (only on change)
        if metric_key == "slow_bpm" and value is not None:
            current_bpm = float(value) if value is not None else None
            # Only log if BPM changed significantly (more than 1 BPM difference)
            if self.last_bpm_value is None or abs(current_bpm - self.last_bpm_value) > 1.0:
                logger.info(f"[GUI] BPM changed: {current_bpm:.1f} BPM")
                self.last_bpm_value = current_bpm
        
        # Format value
        if value is None:
            display_text = "—"
        else:
            if isinstance(value, bool):
                display_text = "✓ YES" if value else "✗ NO"
            elif isinstance(value, str):
                display_text = value
            else:
                try:
                    display_text = metric_def.format_str.format(value)
                except (ValueError, TypeError) as e:
                    display_text = str(value)
                    if metric_key == "slow_bpm":
                        logger.error(f"[GUI] BPM format error: {e}")
        
        # Update label
        if metric_key in self.value_labels:
            self._set(self.value_labels[metric_key], "setText", display_text)

        # Update progress bar (if enabled); whole percents, finer is invisible
        if metric_key in self.progress_bars and isinstance(value, (int, float)) and value is not None:
            progress_value = round(min(100, max(0, (value / metric_def.bar_max) * 100)))
            self._set(self.progress_bars[metric_key], "setValue", progress_value)
