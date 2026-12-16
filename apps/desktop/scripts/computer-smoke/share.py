# The private desktop's own permission window. Never answer a prompt on the host's session.
import os
import subprocess
import sys

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, Gio, GLib

if (os.environ["WAYLAND_DISPLAY"] != "smoke-0"
        or os.environ["XDG_RUNTIME_DIR"] != os.path.join(os.environ["HOME"], "run")
        or not os.path.basename(os.environ["HOME"]).startswith("novadeck-computer-")):
    raise RuntimeError("Not the smoke test's private desktop")


# Electron needs a pointer at launch to see the first click on headless Mutter.
# Leave the keyboard absent so the helper has to start it on the first type.
if len(sys.argv) > 1:
    bus = Gio.bus_get_sync(Gio.BusType.SESSION)
    remote = "org.gnome.Mutter.RemoteDesktop"
    path, = bus.call_sync(remote, "/org/gnome/Mutter/RemoteDesktop", remote,
                          "CreateSession", None, None, 0, 5000, None).unpack()

    def call(method, args=None):
        bus.call_sync(remote, path, remote + ".Session", method, args, None, 0, 5000, None)

    call("Start")
    call("NotifyPointerMotionRelative", GLib.Variant("(dd)", (200, 100)))
    sys.exit(subprocess.call(sys.argv[1:]))


def children(node):
    for i in range(node.get_child_count()):
        yield node.get_child_at_index(i)


def controls(node):
    for child in children(node):
        yield child
        yield from controls(child)


def chooser():
    # The portal can appear before we subscribe, or register with AT-SPI
    # before its controls exist. Inspect once after subscribing, then on events.
    loop = GLib.MainLoop()
    found = None

    def inspect():
        nonlocal found
        for app in children(Atspi.get_desktop(0)):
            if app.get_name() != portal:
                continue
            for window in children(app):
                if window.get_name() != title:
                    continue
                items = {(c.get_role_name(), c.get_name()): c for c in controls(window)}
                if gnome:
                    if (("check box", "Allow Remote Interaction") not in items
                            or ("push button", "Share") not in items
                            or not any(role == "toggle button" for role, _ in items)):
                        continue
                elif not any(name.replace("&", "") == "Approve" for _, name in items):
                    continue
                found = items
                loop.quit()
                return

    listener = Atspi.EventListener.new(lambda *_: GLib.idle_add(inspect))
    events = ["window:create", "window:activate", "object:children-changed:add"]
    for event in events:
        listener.register(event)
    GLib.idle_add(inspect)
    GLib.timeout_add_seconds(30, loop.quit)
    loop.run()
    for event in events:
        listener.deregister(event)
    if found is None:
        raise RuntimeError(f"No {title} controls in {portal} after 30 seconds")
    return found


Atspi.init()
gnome = os.environ["XDG_CURRENT_DESKTOP"] == "GNOME"
portal = "xdg-desktop-portal-gnome" if gnome else "xdg-desktop-portal-kde"
title = "Remote Desktop" if gnome else "Remote Control"
buttons = chooser()
if gnome:
    interaction = buttons["check box", "Allow Remote Interaction"]
    if not interaction.get_state_set().contains(Atspi.StateType.CHECKED):
        interaction.do_action(0)
    # GNOME 46 preselects the only monitor. Clicking it again would deselect it.
    monitor, = [c for (role, _), c in buttons.items() if role == "toggle button"]
    if not monitor.get_state_set().contains(Atspi.StateType.PRESSED):
        monitor.do_action(0)
    share = buttons["push button", "Share"]
else:
    # Qt may mark the mnemonic with an ampersand. Its role name varies with AT-SPI.
    matches = [c for (_, name), c in buttons.items()
               if name.replace("&", "") == "Approve" and "Action" in c.get_interfaces()]
    if len(matches) != 1:
        raise RuntimeError(f"No unique Approve button among {list(buttons)}")
    share = matches[0]
if not share.do_action(0):
    raise RuntimeError("Couldn't share the virtual monitor")
