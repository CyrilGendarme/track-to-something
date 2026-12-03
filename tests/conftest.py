"""Shared fixtures: an offscreen, themed QApplication for the GUI tests."""

from __future__ import annotations

import os

import pytest


@pytest.fixture(scope="session")
def qapp():
    """One QApplication for the session, offscreen unless QT_QPA_PLATFORM is set."""
    os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
    pytest.importorskip("PyQt6.QtWidgets", reason="PyQt6 not installed")
    import src.gui  # noqa: F401 - adds libs/tkinter-ui-kit to sys.path
    from PyQt6.QtWidgets import QApplication
    from qt_ui_kit import apply_theme

    app = QApplication.instance() or QApplication([])
    apply_theme(app)
    yield app
