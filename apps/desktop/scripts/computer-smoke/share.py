# The private desktop's own permission window. Never answer a prompt on the host's session.
import os
import time

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi

if (os.environ["WAYLAND_DISPLAY"] != "smoke-0"
        or os.environ["XDG_RUNTIME_DIR"] != os.path.join(os.environ["HOME"], "run")
        or not os.path.basename(os.environ["HOME"]).startswith("novadeck-computer-")):
    raise RuntimeError("Not the smoke test's private desktop")


def children(node):
    for i in range(node.get_child_count()):
        yield node.get_child_at_index(i)


def controls(node):
    for child in children(node):
        yield child
        yield from controls(child)


# Let the portal lay out its controls after RemoteDesktop.Start.
time.sleep(2)
Atspi.init()
gnome = os.environ["XDG_CURRENT_DESKTOP"] == "GNOME"
portal = "xdg-desktop-portal-gnome" if gnome else "xdg-desktop-portal-kde"
title = "Remote Desktop" if gnome else "Remote control requested"
app = next(app for app in children(Atspi.get_desktop(0)) if app.get_name() == portal)
window = next(window for window in children(app) if window.get_name() == title)
buttons = {(c.get_role_name(), c.get_name()): c for c in controls(window)}
if gnome:
    interaction = buttons["check box", "Allow Remote Interaction"]
    if not interaction.get_state_set().contains(Atspi.StateType.CHECKED):
        interaction.do_action(0)
    # GNOME 46 preselects the only monitor. Clicking it again would deselect it.
    monitor, = [c for (role, _), c in buttons.items() if role == "toggle button"]
    if not monitor.get_state_set().contains(Atspi.StateType.PRESSED):
        monitor.do_action(0)
if not buttons["push button", "Share"].do_action(0):
    raise RuntimeError("Couldn't share the virtual monitor")
