"""Metrics display: only the visible tab is updated, only changed widgets touched."""

from __future__ import annotations

import pytest

from src.analysis.bpm_detectors import BPMEstimate
from src.analysis.tiers.features import FastFeatures, MediumFeatures


@pytest.fixture
def display(qapp):
    from src.gui.metrics_display import RealTimeMetricsDisplay

    widget = RealTimeMetricsDisplay()
    widget.resize(900, 500)
    widget.show()
    qapp.processEvents()
    yield widget
    widget.close()
    widget.deleteLater()
    qapp.processEvents()


def _features(raw: float, bass: float) -> tuple[FastFeatures, MediumFeatures]:
    fast = FastFeatures(timestamp_s=1.0, onset_detected=False, onset_strength=0.0, is_percussive_peak=False,
                        percussive_peak_strength=0.0, raw_energy=raw)
    medium = MediumFeatures(timestamp_s=1.0, bass_energy=bass, mid_energy=0.0, high_energy=0.0,
                            bass_energy_delta=0.0, overall_energy_delta=0.0)
    return fast, medium


def test_only_visible_tab_updates_and_switching_tabs_refreshes(display, qapp) -> None:
    fast, medium = _features(raw=0.5, bass=0.25)
    display.update_features(fast, medium, None)
    qapp.processEvents()  # runs the scheduled refresh
    assert display.value_labels["fast_raw_energy"].text() == "0.500"
    assert display.progress_bars["fast_raw_energy"].value() == 50
    assert display.value_labels["medium_bass"].text() != "0.250"  # hidden tab untouched

    display.notebook.setCurrentWidget(display.tabs["medium"])
    qapp.processEvents()
    assert display.value_labels["medium_bass"].text() == "0.250"


def test_unchanged_values_do_not_touch_widgets(display, qapp) -> None:
    fast, medium = _features(raw=0.5, bass=0.25)
    display.update_features(fast, medium, None)
    qapp.processEvents()

    calls: list[str] = []
    label = display.value_labels["fast_raw_energy"]
    original = label.setText
    label.setText = lambda text: (calls.append(text), original(text))  # type: ignore[method-assign]
    display.update_features(fast, medium, None)
    qapp.processEvents()
    assert calls == []

    fast.raw_energy = 0.75
    display.update_features(fast, medium, None)
    qapp.processEvents()
    assert calls == ["0.750"]


def test_bpm_tab_rows_and_consensus_not_truncated(display, qapp) -> None:
    estimates = {
        "dynamic_kick_band": BPMEstimate(method="dynamic_kick_band", bpm=128.0, confidence=0.8),
        "comb_filter_bank": BPMEstimate(method="comb_filter_bank", bpm=128.4, confidence=0.6),
    }
    display.update_bpm_estimates(estimates)
    qapp.processEvents()
    assert display.bpm_value_labels == {}  # rows are only built while the tab is visible

    display.notebook.setCurrentWidget(display.tabs["bpm"])
    qapp.processEvents()
    assert set(display.bpm_value_labels) == set(estimates)
    assert display.bpm_value_labels["dynamic_kick_band"].text() == " 128.0 BPM  (conf 0.80)"
    assert display.bpm_conf_bars["dynamic_kick_band"].value() == 80
    consensus = display.bpm_consensus_label
    assert consensus.text().endswith(")") and "conf" in consensus.text()
    assert consensus.width() >= consensus.fontMetrics().horizontalAdvance(consensus.text())
