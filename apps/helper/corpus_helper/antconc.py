"""Windows UIA driver for AntConc 4.4.1 / 4.4.2, adapted from an earlier, field-tested AntConc
automation driver and the no-real-input probe (PostMessage clicks, PrintWindow capture, WM_SETTEXT dialogs).
"""

import ctypes
import ctypes.wintypes as wt
import time
from contextvars import ContextVar
from pathlib import Path

import win32api
import win32con as wc
import win32event
import win32gui as gui
import win32process
import win32service
from PIL import Image
from pywinauto import keyboard, mouse
from pywinauto.base_wrapper import BaseWrapper
from pywinauto.controls.uiawrapper import UIAWrapper
from pywinauto.uia_element_info import UIAElementInfo

from .runner import CHECKS, IGNORE

sleep = ContextVar("interruptible_sleep", default=time.sleep)


def blocked(*args, **kwargs):
    raise RuntimeError("禁止真实鼠标键盘输入")


for module, methods in (
    (
        mouse,
        "click double_click right_click wheel_click press release move scroll _perform_click_input _set_cursor_pos",
    ),
    (keyboard, "send_keys SendKeys"),
    (
        BaseWrapper,
        (
            "click_input double_click_input right_click_input press_mouse_input "
            "release_mouse_input move_mouse_input drag_mouse_input wheel_mouse_input "
            "type_keys set_focus"
        ),
    ),
):
    for method in methods.split():
        setattr(module, method, blocked)
        if module is BaseWrapper:
            setattr(UIAWrapper, method, blocked)


def walk(root):
    for el in root.children():
        yield el
        if el.control_type not in {"Table", "Tree", "List", "DataGrid", "TitleBar"}:
            yield from walk(el)


def find(root, kind=None, name=None, cls=None):
    for el in walk(root):
        if (
            (not kind or el.control_type == kind)
            and (name is None or el.name == name)
            and (not cls or el.class_name == cls)
        ):
            return el
    raise LookupError((kind, name, cls))


def wait(test, seconds=30):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        value = test()
        if value:
            return value
        sleep.get()(0.15)
    raise TimeoutError("对话框超时")


def pid_of(hwnd):
    return win32process.GetWindowThreadProcessId(hwnd)[1]


def image_path(pid):
    try:
        process = win32api.OpenProcess(0x1000, False, pid)
        try:
            return Path(win32process.GetModuleFileNameEx(process, 0))
        finally:
            process.Close()
    except (OSError, win32api.error):
        return None


def capture(hwnd):
    import win32ui

    l, t, r, b = gui.GetWindowRect(hwnd)
    size = r - l, b - t
    dc = gui.GetWindowDC(hwnd)
    src = win32ui.CreateDCFromHandle(dc)
    mem = src.CreateCompatibleDC()
    bmp = win32ui.CreateBitmap()
    try:
        bmp.CreateCompatibleBitmap(src, *size)
        mem.SelectObject(bmp)
        if not ctypes.windll.user32.PrintWindow(hwnd, mem.GetSafeHdc(), 2):
            raise RuntimeError("PrintWindow")
        return Image.frombytes("RGB", size, bmp.GetBitmapBits(True), "raw", "BGRX")
    finally:
        mem.DeleteDC()
        src.DeleteDC()
        gui.ReleaseDC(hwnd, dc)
        gui.DeleteObject(bmp.GetHandle())


def invoke(el):
    UIAWrapper(el).iface_invoke.Invoke()
    sleep.get()(0.18)


class Startup(ctypes.Structure):
    _fields_ = [
        ("cb", wt.DWORD),
        ("reserved", wt.LPWSTR),
        ("desktop", wt.LPWSTR),
        ("title", wt.LPWSTR),
        ("size", wt.DWORD * 7),
        ("flags", wt.DWORD),
        ("show", wt.WORD),
        ("n", wt.WORD),
        ("data", wt.LPVOID),
        ("stdio", wt.HANDLE * 3),
    ]


class Process(ctypes.Structure):
    _fields_ = [
        ("handle", wt.HANDLE),
        ("thread", wt.HANDLE),
        ("pid", wt.DWORD),
        ("tid", wt.DWORD),
    ]

    def exited(self):
        return win32event.WaitForSingleObject(self.handle, 0) != win32event.WAIT_TIMEOUT


class AntConc:
    def __init__(self, exe, *, installed=False):
        self.exe = Path(exe).resolve()
        root = Path(__file__).resolve().parents[3] / "tmp"
        if not installed and not any(
            self.exe.is_relative_to(root / p)
            for p in ("p13-3/h1", "antconc/portable-copy")
        ):
            raise RuntimeError("AntConc 未找到：仅限任务复制件")
        if not self.exe.is_file() or self.exe.name.lower() != "antconc.exe":
            raise RuntimeError("AntConc 未找到")
        from .windows import file_version

        self.version = file_version(self.exe)
        if self.version not in {"4.4.1", "4.4.2"}:
            raise RuntimeError(f"版本不支持：{self.version}")
        self.user = self.exe.parent / "_internal/app_resources/corpora/user"
        if not self.user.resolve().is_relative_to(self.exe.parent):
            raise RuntimeError("界面与预期不同：库目录指向复制件以外")

    def check_available(self):
        if any(image_path(pid) == self.exe for pid in win32process.EnumProcesses()):
            raise RuntimeError("AntConc 已在运行")

    def launch(self):
        self.check_available()
        name = win32service.GetUserObjectInformation(
            win32service.GetThreadDesktop(win32api.GetCurrentThreadId()),
            win32service.UOI_NAME,
        )
        if not name.startswith("CorpusHelper"):
            raise RuntimeError("需要独立桌面")
        startup = Startup(
            cb=ctypes.sizeof(Startup), desktop=name, flags=1, show=wc.SW_SHOWNOACTIVATE
        )
        proc = Process()
        if not ctypes.windll.kernel32.CreateProcessW(
            str(self.exe),
            None,
            None,
            None,
            False,
            0,
            None,
            str(self.exe.parent),
            ctypes.byref(startup),
            ctypes.byref(proc),
        ):
            raise ctypes.WinError()
        win32api.CloseHandle(proc.thread)
        self.proc = proc
        if image_path(self.proc.pid) != self.exe:
            raise RuntimeError("进程路径不符")
        self.main = self.window("AntConc", 120)
        if self.main.class_name == "LicenseAcceptanceDialog":
            raise RuntimeError("等待许可协议")
        if self.main.class_name != "MainWindow":
            raise LookupError("MainWindow")
        sleep.get()(0.6)
        self.guard()

    def windows(self):
        if self.proc.exited():
            raise RuntimeError("AntConc 已退出")
        result = {}

        def collect(h, _):
            if pid_of(h) == self.proc.pid and gui.IsWindowVisible(h):
                result[h] = gui.GetWindowText(h)
            return True

        gui.EnumWindows(collect, None)
        return result

    def window(self, title, seconds=30):
        def get():
            for h, text in self.windows().items():
                if "license" in text.lower():
                    raise RuntimeError("等待许可协议")
                if text == title:
                    return UIAElementInfo(h)

        return wait(get, seconds)

    def post(self, hwnd, msg, w=0, l=0):
        if self.proc.exited() or pid_of(hwnd) != self.proc.pid:
            raise RuntimeError("窗口不属于任务")
        gui.PostMessage(hwnd, msg, w, l)

    def click(self, hwnd, rect):
        x, y = gui.ScreenToClient(
            hwnd, ((rect.left + rect.right) // 2, (rect.top + rect.bottom) // 2)
        )
        self.point(hwnd, x, y)

    def point(self, hwnd, x, y):
        # The asynchronous updater may appear after the manager is already open.
        if "Update Available" in self.windows().values():
            self.guard()
        lp = win32api.MAKELONG(x & 65535, y & 65535)
        self.post(hwnd, wc.WM_MOUSEMOVE, 0, lp)
        self.post(hwnd, wc.WM_LBUTTONDOWN, wc.MK_LBUTTON, lp)
        self.post(hwnd, wc.WM_LBUTTONUP, 0, lp)
        sleep.get()(0.3)

    def close(self):
        if hasattr(self, "proc"):
            if self.proc.exited():
                win32api.CloseHandle(self.proc.handle)
                return
            try:
                for h in self.windows():
                    self.post(h, wc.WM_CLOSE)
                win32event.WaitForSingleObject(self.proc.handle, 6000)
            finally:
                if not self.proc.exited():
                    win32api.TerminateProcess(self.proc.handle, 1)
                    win32event.WaitForSingleObject(self.proc.handle, 5000)
                win32api.CloseHandle(self.proc.handle)

    def guard(self):
        for h, title in self.windows().items():
            if "license" in title.lower() or (
                title and UIAElementInfo(h).class_name == "LicenseAcceptanceDialog"
            ):
                raise RuntimeError("等待许可协议")
            if title == "Update Available":
                invoke(find(UIAElementInfo(h), "Button", "Close", "QPushButton"))
                wait(lambda hwnd=h: hwnd not in self.windows())

    def popup(self):
        def get():
            popups = [h for h in self.windows() if "Popup" in gui.GetClassName(h)]
            return popups[0] if len(popups) == 1 else None

        return wait(get, 5)

    def menu(self, top, item, native=False):
        self.guard()
        bar = next(e for e in self.main.children() if e.class_name == "QMenuBar")
        UIAWrapper(find(bar, "MenuItem", top)).iface_expand_collapse.Expand()
        h = self.popup()
        action = find(bar, "MenuItem", item)
        if native:
            self.click(h, action.rectangle)
        else:
            invoke(action)

    def file_dialog(self, title, path, edit_id):
        def dialog():
            return next(
                (
                    h
                    for h, t in self.windows().items()
                    if t == title and gui.GetClassName(h) == "#32770"
                ),
                None,
            )

        try:
            dlg = wait(dialog)
        except TimeoutError as exc:
            raise TimeoutError(f"对话框超时：{title}") from exc

        def edit():
            edits = []

            def collect(h, _):
                if (
                    gui.GetClassName(h) == "Edit"
                    and gui.GetDlgCtrlID(h) == edit_id
                    and pid_of(h) == self.proc.pid
                ):
                    edits.append(h)
                return True

            gui.EnumChildWindows(dlg, collect, None)
            return edits[0] if len(edits) == 1 else None

        field = wait(edit)
        sleep.get()(0.25)
        if not gui.SendMessageTimeout(
            field, wc.WM_SETTEXT, 0, str(path.resolve()), wc.SMTO_ABORTIFHUNG, 3000
        )[1]:
            raise RuntimeError("对话框超时")
        self.post(dlg, wc.WM_COMMAND, wc.IDOK)
        if path.is_dir():
            # The folder picker may first navigate to the requested directory.
            sleep.get()(0.8)
            if dialog() == dlg:
                current = UIAWrapper(UIAElementInfo(field)).iface_value.CurrentValue
                if current not in (path.name, str(path.resolve())):
                    raise RuntimeError("设置不一致：文件夹")
                self.post(gui.GetDlgItem(dlg, wc.IDOK), wc.BM_CLICK)
        wait(lambda: not dialog())
        sleep.get()(0.25)

    def combo(self, el, want):
        value = UIAWrapper(el).iface_value
        if value.CurrentValue != want:
            invoke(el)
            popup = self.popup()
            items = find(UIAElementInfo(popup), "List").children()
            choices = [i for i in items if i.name == want]
            if len(choices) != 1:
                raise LookupError((want, [i.name for i in items]))
            self.click(popup, choices[0].rectangle)
            wait(lambda: popup not in self.windows(), 5)
        return value.CurrentValue

    def manager(self):
        self.menu("File", "Open Corpus Manager...")
        w = self.window("Corpus Manager")
        sleep.get()(0.3)
        return w

    def finish(self, w, name="OK"):
        invoke(find(w, "Button", name))
        wait(lambda: w.handle not in self.windows())
        sleep.get()(0.25)

    def tokens(self, cm):
        self.click(
            cm.handle, find(cm, "Button", "Show Token Definition Settings").rectangle
        )
        token = self.window("Token Definition Settings")
        radio = find(token, "RadioButton", "Character-Classes")
        select(radio)
        controls = list(walk(token))
        groups = [
            c
            for c in controls
            if c.control_type == "CheckBox" and c.class_name == "QGroupBox"
        ]
        names = {e.name for e in groups}
        required = {
            "Letters",
            "Numbers",
            "Unicode Punctuation",
            "Custom Punctuation",
            "Marks",
            "Symbols",
            "User-Appended Characters",
            "Number Replacement",
            *IGNORE.split(" / "),
        }
        if names != required:
            raise LookupError(names ^ required)
        for el in groups:
            toggle(el, el.name == "Letters")
            if el.name == "Letters":
                for part in el.children():
                    if part.control_type == "CheckBox":
                        toggle(part, True)
        got = {el.name: checked(el) for el in groups}
        if not selected(radio) or [k for k, v in got.items() if v] != ["Letters"]:
            raise RuntimeError("设置不一致：Character-Classes")
        self.finish(token, "Apply")
        return got

    def build(self, name, folder, role):
        cm = self.manager()
        invoke(find(cm, "TabItem", "Corpus Builder (Files)"))
        b = find(cm, cls="WidgetRawFilesCorpusBuilder")
        invoke(find(b, "Button", "Clear"))
        self.click(cm.handle, find(b, "Button", "Add Directory").rectangle)
        self.file_dialog("Open File Directory", folder, 1152)
        files = [
            c.name
            for c in find(b, cls="ListViewDragDrop").children()
            if c.control_type == "ListItem"
        ]
        labels = [c.name for c in walk(b) if c.class_name == "QLabel"]
        count = int(labels[labels.index("No. of files:") + 1])
        expected = {p.name for p in folder.iterdir()}
        if not files or not set(files) <= expected or count != len(expected):
            raise RuntimeError(f"设置不一致：文件列表，已读 {count} 篇")
        edit = UIAWrapper(find(b, "Edit", cls="QLineEdit")).iface_value
        edit.SetValue(name)

        def expand(text):
            button = next(
                e
                for e in walk(b)
                if e.class_name == "QToolBoxButton" and text in e.name
            )
            if "▸" in button.name:
                invoke(button)

        expand("Indexer Options")
        indexer = self.combo(
            find(find(b, cls="WidgetManagerIndexerOptions"), "ComboBox"),
            "simple_word_indexer",
        )
        expand("Encoding, Token Definition")
        for key in ("UTF-8", "One text per file"):
            select(find(b, "RadioButton", key))
        classes = self.tokens(cm)
        result = {
            "Corpus Name": edit.CurrentValue,
            "Indexer": indexer,
            "Character-Classes": classes,
            "files": count,
            "Encoding": selected_name(b, ["UTF-8", "Other"]),
            "Row Processor": selected_name(
                b, ["One text per file", "One text per row"]
            ),
        }
        if (
            result["Corpus Name"] != name
            or indexer != "simple_word_indexer"
            or result["Encoding"] != "UTF-8"
            or result["Row Processor"] != "One text per file"
        ):
            raise RuntimeError(f"设置不一致：{result}")
        if (self.user / (name + ".db")).exists():
            raise RuntimeError("设置不一致：库名冲突")
        self.click(cm.handle, find(b, "Button", "Create").rectangle)
        info = self.window("Information", 300)
        self.finish(info, f"Use as {role} corpus")
        self.finish(cm)
        return result

    def load(self, name, role):
        cm = self.manager()
        invoke(find(cm, "TabItem", "Corpus Library"))
        tree = find(cm, cls="TreeWidgetCorpusLibrary")
        dbs = sorted(self.user.glob("*.db"))
        i = [p.stem for p in dbs].index(name)
        sizes = [
            f"{n / 1048576:.1f} MB" if n >= 1048576 else f"{n / 1024:.1f} KB"
            for n in (p.stat().st_size for p in dbs)
        ]
        # User rows end the library. Match the complete visible sequence before clicking.
        for attempt in range(15):
            cells = [e for e in tree.children() if e.control_type == "TreeItem"]
            rows = [
                cells[k : k + 3]
                for k in range(0, len(cells) - 2, 3)
                if cells[k + 1].name.strip()
            ]
            seen = [row[1].name.strip() for row in rows]
            offsets = [
                j
                for j in range(len(dbs) - len(seen) + 1)
                if seen and sizes[j : j + len(seen)] == seen
            ]
            bounds = tree.rectangle
            direction = -1
            if len(offsets) == 1:
                pos = i - offsets[0]
                if 0 <= pos < len(rows):
                    rect = rows[pos][2].rectangle
                    if (
                        rect.top > bounds.top + rect.height()
                        and rect.bottom <= bounds.bottom
                    ):
                        break
                    direction = 1 if rect.top <= bounds.top + rect.height() else -1
                elif pos < 0:
                    direction = 1
            x, y = bounds.mid_point()
            self.post(
                cm.handle,
                wc.WM_MOUSEWHEEL,
                (direction * 120) << 16,
                win32api.MAKELONG(x, y),
            )
            sleep.get()(0.25)
        else:
            raise LookupError(f"Corpus Library {sizes} / {seen}")
        left, top, _, _ = gui.GetWindowRect(cm.handle)
        cell = capture(cm.handle).crop(
            (rect.left - left, rect.top - top, rect.right - left, rect.bottom - top)
        )
        x = action_center(cell, dpi(cm.handle), role)
        pt = gui.ScreenToClient(
            cm.handle, (rect.left + x, (rect.top + rect.bottom) // 2)
        )
        self.point(cm.handle, *pt)
        sleep.get()(0.5)
        if "Information" in self.windows().values():
            self.finish(self.window("Information"))
        self.finish(cm)

    def panel(self):
        result = {}
        for g in walk(self.main):
            if g.class_name == "CorpusListViewer":
                text = [e.name for e in g.children() if e.control_type == "Text"]
                if text[2]:
                    result[text[0].split()[0].lower()] = {
                        "name": text[2],
                        "files": int(text[4].replace(",", "")),
                        "tokens": int(text[6].replace(",", "")),
                    }
        return result

    def stoplist_view(self, w, page):
        # Qt exposes the QListWidget viewport as a single Group with no item text.
        # Compare visible contents after importing the checked file and reopening.
        rect = by_id(walk(page), "listWidgetStopList").rectangle
        l, t, _, _ = gui.GetWindowRect(w.handle)
        image = capture(w.handle).crop(
            (
                rect.left - l + 5,
                rect.top - t + 5,
                rect.right - l - 5,
                rect.bottom - t - 5,
            )
        )
        return image.tobytes()

    def settings(self, tool, plan, write=False, stoplist=None):
        result = {}
        for title, groups in (
            ("Global Settings", ["Stoplist/Allowlist", "Statistics"]),
            ("Tool Settings", ["Tool Settings"]),
        ):
            if not any(plan[k] for k in groups):
                result[title] = {}
                continue
            self.menu("Settings", title)
            w = self.window("AntConc - " + title)
            for group in groups:
                text = tool if group == "Tool Settings" else group
                side = find(w, "List", "", "QListWidget")
                item = next(e for e in side.children() if e.name == text)
                self.click(w.handle, item.rectangle)
                page = find(w, cls="QStackedWidget")
                result[group] = self.controls(page, plan[group], write)
                if write and group == "Stoplist/Allowlist" and stoplist:
                    clear = by_id(walk(page), "pushButtonClearStopList")
                    self.click(w.handle, clear.rectangle)
                    empty = self.stoplist_view(w, page)
                    add = by_id(walk(page), "pushButtonAddStopListFile")
                    self.click(w.handle, add.rectangle)
                    self.file_dialog("Choose a stoplist", stoplist, 1148)
                    self.stoplist_pixels = self.stoplist_view(w, page)
                    if self.stoplist_pixels == empty:
                        raise RuntimeError("设置不一致：未载入停用词表")
                if (
                    not write
                    and group == "Stoplist/Allowlist"
                    and plan[group].get("Stoplist")
                    and self.stoplist_view(w, page) != self.stoplist_pixels
                ):
                    raise RuntimeError("设置不一致：停用词表显示内容已变")
            if write:
                self.finish(w, "Apply")
            else:
                self.post(w.handle, wc.WM_CLOSE)
                wait(lambda hwnd=w.handle: hwnd not in self.windows())
        return result

    def controls(self, root, plan, write):
        elements = list(walk(root))
        result = {}
        for key, want in plan.items():
            if key in ("Search Term Position", "View Style"):
                options = (
                    ["On Left", "On Right"]
                    if key == "Search Term Position"
                    else ["Table view", "Graphic view"]
                )
                if want not in options:
                    raise LookupError(want)
                if write:
                    select(find(root, "RadioButton", want))
                result[key] = selected_name(root, options)
                continue
            el = control(elements, key)
            wrapper = UIAWrapper(el)
            if el.control_type == "CheckBox":
                if write:
                    toggle(el, want)
                got = checked(el)
            elif el.control_type == "Spinner":
                if write:
                    number = int(str(want).rstrip("LR"))
                    if wrapper.iface_range_value.CurrentValue != number:
                        wrapper.iface_range_value.SetValue(float(number))
                        sleep.get()(0.15)
                if key in ("Window Span From", "To"):
                    got = wrapper.iface_value.CurrentValue
                else:
                    got = int(wrapper.iface_range_value.CurrentValue)
            elif el.control_type == "Edit":
                if write:
                    wrapper.iface_value.SetValue(want)
                got = wrapper.iface_value.CurrentValue or ""
            elif el.control_type == "ComboBox":
                if write:
                    self.combo(el, want)
                got = wrapper.iface_value.CurrentValue
            else:
                raise LookupError(key)
            result[key] = got
        return result

    def page(self, tool):
        bar = find(self.main, cls="QTabBar")
        if bar.name != tool:
            raise RuntimeError(f"设置不一致：{bar.name} / {tool}")
        return find(self.main, cls="QStackedWidget").children()[0], bar.name

    def configure(self, tool, plan, stoplist):
        self.guard()
        invoke(find(self.main, "TabItem", tool))
        self.settings(tool, plan, True, stoplist)
        page, _ = self.page(tool)
        self.controls(page, plan["main"], True)

    def readback(self, tool, plan):
        settings = self.settings(tool, plan)
        page, actual = self.page(tool)
        settings["main"] = self.controls(page, plan["main"], False)
        return {"tool": actual, "settings": settings, "corpora": self.panel()}

    def start(self):
        self.guard()
        status = next(e for e in self.main.children() if e.class_name == "QStatusBar")

        def current():
            return [e.name for e in status.children() if e.control_type == "Text"][-1]

        before = current()
        invoke(find(find(self.main, cls="Controller"), "Button", "Start"))

        def done():
            self.guard()
            if "Warning" in self.windows().values():
                box = self.window("Warning")
                raise LookupError(
                    [e.name for e in walk(box) if e.control_type == "Text"]
                )
            text = current()
            return text.startswith("Time taken") and text != before

        wait(done, 300)
        sleep.get()(0.4)

    def screenshot(self):
        self.guard()
        h = self.main.handle
        if pid_of(h) != self.proc.pid or not gui.IsWindowEnabled(h):
            raise LookupError("MainWindow")
        return capture(h), dpi(h)

    def export(self, path):
        if path.exists():
            raise RuntimeError("产物不全：导出路径已存在")
        self.menu("File", "Save Current Tab Results...", native=True)
        self.file_dialog("Save Results", path, 1001)
        self.finish(self.window("Information"))
        if not path.is_file():
            raise RuntimeError("产物不全：导出失败")


def by_id(elements, name):
    return next(e for e in elements if e.automation_id.endswith("." + name))


IDS = {
    "Normalized frequency multiplier": "spinBoxNormFreq",
    "Floating-point precision": "spinBoxFloatPrecision",
    "Likelihood Measure": "comboBoxProbStat",
    "Likelihood Measure Threshold": "comboBoxProbStatThreshold",
    "Effect Size Measure": "comboBoxEffectStat",
    "Effect Size Measure Threshold": "comboBoxEffectStatThreshold",
    "Dispersion measure": "comboBoxDispersionMeasure",
    "Dispersion bin size": "spinBoxBinSize",
}


def control(elements, key):
    if key in IDS:
        return by_id(elements, IDS[key])
    if key == "Search Query":
        return next(e for e in elements if e.class_name == "QLineEdit")
    if key == "Order":
        return next(
            e
            for e in elements
            if e.control_type == "ComboBox"
            and (UIAWrapper(e).iface_value.CurrentValue or "").startswith("Order by ")
        )
    if key in CHECKS and key != "Overlay":
        return next(
            e for e in elements if e.control_type == "CheckBox" and e.name == key
        )
    label = "From" if key == "Window Span From" else key
    for i, e in enumerate(elements):
        if e.control_type == "Text" and e.name == label:
            following = elements[i + 1]
            if following.control_type in {"ComboBox", "Spinner", "CheckBox"}:
                return following
    raise LookupError(key)


def dpi(h):
    return ctypes.windll.user32.GetDpiForWindow(h) / 96


def action_center(cell, scale, role):
    # driver.py _action_buttons, applied only to the manager's PrintWindow bitmap.
    pixels = cell.load()
    clusters = []
    for x in range(cell.width):
        if any(max(pixels[x, y]) - min(pixels[x, y]) > 70 for y in range(cell.height)):
            if not clusters or x - clusters[-1][1] > max(4, round(4 * scale)):
                clusters.append([x, x])
            clusters[-1][1] = x
    if len(clusters) != 5:
        raise LookupError(f"Corpus Library Actions {clusters}")
    return sum(clusters[{"target": 0, "reference": 1}[role]]) // 2


def selected(el):
    return bool(UIAWrapper(el).iface_selection_item.CurrentIsSelected)


def select(el):
    if not selected(el):
        invoke(el)
    if not selected(el):
        raise RuntimeError(f"设置不一致：{el.name}")


def selected_name(root, names):
    return next(name for name in names if selected(find(root, "RadioButton", name)))


def checked(el):
    return bool(UIAWrapper(el).iface_toggle.CurrentToggleState)


def toggle(el, want):
    if checked(el) != want:
        UIAWrapper(el).iface_toggle.Toggle()
        sleep.get()(0.15)
    if checked(el) != want:
        raise RuntimeError(f"设置不一致：{el.name}")
