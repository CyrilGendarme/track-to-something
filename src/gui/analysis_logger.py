"""Analysis results logging and display widget."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from datetime import datetime
import logging

from PyQt6.QtCore import Qt
from PyQt6.QtWidgets import QPushButton, QWidget

from qt_ui_kit import HeaderLabel, LogView, hbox, vbox
from qt_ui_kit.theme import SPACE_XS

HEADER = "Time             | Operation                      | Value      | Latency  | Frequency Range"

# Row highlight -> LogView level (kit colours: error = danger red, etc.)
LEVEL_CRITICAL = "error"
LEVEL_WARNING = "warning"
LEVEL_EVENT = "success"

logger = logging.getLogger(__name__)


@dataclass
class AnalysisResult:
    """Single analysis result entry."""
    timestamp: str
    operation: str
    value: float
    latency_ms: float
    frequency_range: str = "all"
    
    def as_row(self) -> str:
        """Format as a log row."""
        return f"[{self.timestamp}] {self.operation:30s} | {self.value:10.4f} | {self.latency_ms:7.2f}ms | {self.frequency_range}"


class AnalysisLogger(QWidget):
    """Widget for displaying analysis results with latency tracking."""

    def __init__(
        self,
        max_entries: int = 1000,
        parent: QWidget | None = None,
    ):
        """Initialize the analysis logger.

        Args:
            max_entries: Maximum number of log entries to keep (in memory and on screen)
            parent: Parent widget
        """
        super().__init__(parent)
        self.frame = self  # the Tk version wrapped a frame; kept for callers
        self.max_entries = max_entries
        self.entries: deque[AnalysisResult] = deque(maxlen=max_entries)

        # Header
        title_label = HeaderLabel("Analysis Results & Latency Log")

        self.clear_button = QPushButton("Clear Log")
        self.clear_button.clicked.connect(lambda: self.clear())

        self.pause_button = QPushButton("Pause")
        self.pause_button.clicked.connect(lambda: self._toggle_pause())

        self._paused = False

        # Column header + separator: a two-line LogView that stays put while
        # the log scrolls (its horizontal scroll follows the log's)
        self.header_view = LogView(height=2)
        header_text = self.header_view.text
        header_text.setVerticalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        header_text.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        header_text.setFixedHeight(round(
            header_text.fontMetrics().lineSpacing() * 2
            + 2 * header_text.document().documentMargin()
            + 2 * header_text.frameWidth()
        ) + 2)
        header_text.setFocusPolicy(Qt.FocusPolicy.NoFocus)
        self._add_header_line()

        # Read-only log with scrollbars (kit LogView; its QPlainTextEdit is text_widget).
        # max_lines drops the oldest rows beyond max_entries.
        self.log_view = LogView(height=15, wrap=False, max_lines=max_entries)
        self.text_widget = self.log_view.text
        self.text_widget.horizontalScrollBar().valueChanged.connect(
            header_text.horizontalScrollBar().setValue
        )

        header_row = hbox(title_label, None, self.clear_button, self.pause_button, spacing=SPACE_XS)
        layout = vbox(header_row, self.header_view, self.log_view, spacing=0, parent=self)
        layout.setStretch(2, 1)
        layout.insertSpacing(1, SPACE_XS)

    def _add_header_line(self) -> None:
        """Show the column header line."""
        self.header_view.clear()
        self.header_view.append(HEADER, "header")
        self.header_view.append("─" * len(HEADER), "dim")
        self.header_view.text.verticalScrollBar().setValue(0)  # append scrolls to the end

    def log_result(
        self,
        operation: str,
        value: float,
        latency_ms: float,
        frequency_range: str = "all",
    ) -> None:
        """Log an analysis result.

        Args:
            operation: Name of the analysis operation
            value: The result value
            latency_ms: Time taken in milliseconds
            frequency_range: Frequency range analyzed (e.g., "bass", "mid", "high")
        """
        if self._paused:
            return

        # Highlight if latency is high
        if latency_ms > 30:
            level = LEVEL_CRITICAL
        elif latency_ms > 15:
            level = LEVEL_WARNING
        else:
            level = None

        result = AnalysisResult(
            timestamp=datetime.now().strftime("%H:%M:%S.%f")[:-3],
            operation=operation,
            value=value,
            latency_ms=latency_ms,
            frequency_range=frequency_range,
        )

        self.entries.append(result)

        # Update the log view (auto-scrolls to the bottom)
        self.log_view.append(result.as_row(), level)

    def log_event(self, event_type: str, data: dict) -> None:
        """Log a detected event.

        Args:
            event_type: Type of event (e.g., "beat_detected", "onset")
            data: Event data dictionary
        """
        if self._paused:
            return

        self.log_view.append(f">>> EVENT: {event_type} | {data}", LEVEL_EVENT)

    def clear(self) -> None:
        """Clear all log entries."""
        self.entries.clear()
        self.log_view.clear()

    def _toggle_pause(self) -> None:
        """Toggle pause state."""
        self._paused = not self._paused
        self.pause_button.setText("Resume" if self._paused else "Pause")

    def get_widget(self) -> QWidget:
        """Get the widget to add to a layout (the logger itself)."""
        return self
