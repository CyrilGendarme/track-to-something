"""Test main GUI initialization without running the pipeline (manual script).

Runs offscreen by default (set QT_QPA_PLATFORM=xcb/windows to see the window).
Note: it enumerates real audio devices, like the app at startup.
"""

import logging
import os

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
logging.basicConfig(level=logging.INFO)

from PyQt6.QtWidgets import QApplication

from src.gui.main_gui import AudioAnalysisGUI
from qt_ui_kit import apply_theme

app = QApplication.instance() or QApplication([])
apply_theme(app)

print("Creating GUI...")
window = AudioAnalysisGUI()
window.show()
app.processEvents()

print("✅ GUI created successfully!")
print("Verifying metrics display exists...")
assert hasattr(window, 'metrics_display'), "metrics_display attribute missing"
print(f"✅ Metrics display widget: {window.metrics_display}")

print("Closing GUI...")
window.close()
window.deleteLater()
app.processEvents()

print("✅ GUI initialization and cleanup successful!")
