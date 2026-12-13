"""네이버 범주 수정 창에서 사용자가 요청한 이름과 색만 읽는다."""
import json
from urllib.parse import urlsplit

from .paths import ROOT, STATIC


def allowed_page(url):
    try:
        page = urlsplit(url)
        return (page.scheme == "https" and page.hostname in
                {"calendar.naver.com", "nid.naver.com"} and page.port in (None, 443)
                and page.username is None)
    except ValueError:
        return False


def read_categories(owner):
    # 네이버 페이지에는 pywebview API를 노출하지 않는다.
    from Microsoft.Web.WebView2.WinForms import CoreWebView2CreationProperties, WebView2
    from System import Uri
    from System.Windows.Forms import Button, DockStyle, Form, FormStartPosition, Timer

    script = (STATIC / "read-naver-categories.js").read_text(encoding="utf-8")
    dialog = Form()
    dialog.Text = "네이버 로그인 후 범주 일정 보기 → 범주 수정을 열어 주세요"
    dialog.StartPosition = FormStartPosition.CenterParent
    dialog.Width, dialog.Height = 1120, 800
    browser = WebView2()
    props = CoreWebView2CreationProperties()
    props.UserDataFolder = str(ROOT / "data" / "naver-import-webview")
    props.set_IsInPrivateModeEnabled(True)
    browser.CreationProperties = props
    browser.Dock = DockStyle.Fill
    read = Button()
    read.Dock = DockStyle.Bottom
    read.Height = 48
    read.Text = "범주 일정 보기 → 범주 수정 화면을 연 뒤 여기를 눌러 이름 가져오기"
    read.Enabled = False
    dialog.Controls.Add(browser)
    dialog.Controls.Add(read)
    timer = Timer()
    timer.Interval = 100
    result = None
    pending = None
    ticks = 0

    def navigate(sender, args):
        args.Cancel = not allowed_page(str(args.Uri))

    def initialized(sender, args):
        if not args.IsSuccess:
            read.Text = "네이버 창을 열지 못했습니다. 창을 닫고 다시 시도해 주세요."
            return
        core = browser.CoreWebView2
        core.NewWindowRequested += block_popup
        core.Settings.AreHostObjectsAllowed = False
        core.Settings.IsWebMessageEnabled = False
        core.Settings.IsPasswordAutosaveEnabled = False
        read.Enabled = True

    def block_popup(sender, args):
        args.Handled = True

    def retry():
        timer.Stop()
        read.Enabled = True
        read.Text = "범주 35개를 확인하지 못했습니다. 범주 수정 화면에서 다시 눌러 주세요."

    def start(sender, args):
        nonlocal pending, ticks
        try:
            read.Enabled = False
            ticks = 0
            pending = browser.CoreWebView2.ExecuteScriptAsync(script)
            timer.Start()
        except Exception:
            retry()

    def finish(sender, args):
        nonlocal result, ticks
        ticks += 1
        if not pending.IsCompleted and ticks < 100:
            return
        timer.Stop()
        if not pending.IsCompleted or pending.IsCanceled or pending.IsFaulted:
            return retry()
        try:
            rows = json.loads(str(pending.Result))
        except ValueError:
            return retry()
        if not isinstance(rows, list) or len(rows) != 35:
            return retry()
        result = rows
        dialog.Close()

    browser.NavigationStarting += navigate
    browser.CoreWebView2InitializationCompleted += initialized
    read.Click += start
    timer.Tick += finish
    try:
        browser.Source = Uri("https://calendar.naver.com/")
        dialog.ShowDialog(owner)
        return result
    finally:
        timer.Dispose()
        dialog.Dispose()
