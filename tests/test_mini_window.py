from unittest.mock import Mock, patch
from app.mini_window import MiniWindow, window_settings


def test_window_settings_validate():
    s = window_settings({'x': -1000, 'width': 12, 'height': 9000, 'pinned': False})
    assert (s['x'], s['width'], s['height'], s['pinned']) == (-1000, 280, 312, False)
    assert window_settings({'width': True, 'height': '500'}) == window_settings(None)


def test_attach_reuses_original_window(tmp_path):
    from webview.event import Event
    desk = Mock()
    desk.win.events = type('Events', (), {})()
    for name in ('moved', 'resized', 'minimized', 'restored'):
        setattr(desk.win.events, name, Event(desk.win))
    mini = MiniWindow(desk, tmp_path / 'mini.json')
    with patch('webview.create_window') as create:
        mini.attach()
    assert mini.win is desk.win
    create.assert_not_called()


def test_modes_resize_same_window_and_preserve_large_state(tmp_path):
    desk = Mock(quitting=False)
    mini = MiniWindow(desk, tmp_path / 'mini.json')
    mini.win = desk.win
    large = dict(x=100, y=50, width=1400, height=900, maximized=True)
    mini.capture_large = lambda: setattr(mini, 'large', large.copy())
    mini.apply_bounds = Mock()
    mini.geometry = Mock()
    mini.show()
    assert mini.active
    mini.apply_bounds.assert_called_once_with(mini.settings, True)
    mini.win.evaluate_js.assert_called_with('window.setMiniMode(true)')
    mini.open_main('2026-12-08')
    assert not mini.active
    mini.apply_bounds.assert_called_with(large, False)
    mini.win.evaluate_js.assert_called_with('window.openMiniDay?.("2026-12-08")')
    assert mini.win is desk.win


def test_only_mini_geometry_is_saved(tmp_path):
    mini = MiniWindow(Mock(quitting=False), tmp_path / 'mini.json')
    mini.win = Mock()
    mini.win.native = type('Form', (), {'WindowState': 'Normal', '_scale': 1.5,
                                       'Left': -900, 'Top': 90, 'Width': 600, 'Height': 750})()
    mini.active = mini.tracking = True
    with patch('app.desktop._invoke', side_effect=lambda win, fn: fn()):
        mini.geometry()
        mini.pin(False)
        mini.active = False
        mini.win.native.Width = 2100
        mini.geometry()
    mini.save()
    restored = MiniWindow(Mock(), mini.path)
    assert restored.settings['width'] == 400
    assert restored.settings['x'] == -600
    assert restored.settings['pinned'] is False


def test_invalid_date_cannot_change_mode(tmp_path):
    import pytest
    mini = MiniWindow(Mock(), tmp_path / 'mini.json')
    mini.active = True
    with pytest.raises(ValueError):
        mini.open_main('not-a-date')
    assert mini.active


def test_embedded_mini_page_and_cookie(client):
    main = client.get('/')
    assert 'id="mini-frame"' in main.text
    assert '미니 버전' in main.text
    mini = client.get('/mini')
    assert mini.status_code == 200
    assert mini.headers['x-frame-options'] == 'SAMEORIGIN'
    assert main.headers['x-frame-options'] == 'DENY'
    assert 'httponly' in mini.headers['set-cookie'].lower()
    assert 'window.parent?.pywebview?.api' in client.get('/static/mini.js').text


def test_restart_restores_last_mode_and_bounds(tmp_path):
    path = tmp_path / 'mini.json'
    mini = MiniWindow(Mock(quitting=False), path)
    mini.win = Mock()
    mini.capture_large = Mock()
    mini.apply_bounds = Mock()
    mini.geometry = Mock()
    mini.settings.update(x=135, y=240, width=420, height=560)
    assert not mini.start_mini
    mini.show()
    restored = MiniWindow(Mock(), path)
    assert restored.start_mini
    assert [restored.settings[k] for k in ('x','y','width','height')] == [135,240,420,560]
    mini.open_main()
    assert not MiniWindow(Mock(), path).start_mini


def test_agenda_expands_and_collapses_without_changing_position(tmp_path):
    mini = MiniWindow(Mock(quitting=False), tmp_path / 'mini.json')
    mini.active = mini.tracking = True
    mini.settings.update(x=120, y=100, width=350, height=340)
    mini.geometry = Mock()
    def apply(bounds, small):
        assert small
        mini.settings.update({k: bounds[k] for k in ('x','y','width','height')})
    mini.apply_bounds = Mock(side_effect=apply)
    mini._apply_min_size = Mock()
    mini.agenda(True)                  # 창이 최소 높이보다 작을 때만 최소 높이까지
    assert mini.settings['height'] == MiniWindow.MIN_H_OPEN
    mini.agenda(True)
    assert mini.apply_bounds.call_count == 1
    mini.agenda(False)                 # 접어도 사용자가 정한 크기 그대로
    assert [mini.settings[k] for k in ('x','y','width','height')] == [120,100,350,MiniWindow.MIN_H_OPEN]
    mini.settings['height'] = 600
    mini.agenda(True)                  # 충분히 크면 창 크기를 바꾸지 않는다
    assert mini.settings['height'] == 600 and mini.apply_bounds.call_count == 1
    mini.agenda(False)
    assert not MiniWindow(Mock(), mini.path).settings['agenda_open']


def test_footer_removal_migrates_height_only_once():
    old = dict(width=280, height=320, x=1636, y=404, agenda_open=False, pinned=True)
    new = window_settings(old)
    assert new['height'] == 292
    assert (new['x'], new['y'], new['width']) == (1636,404,280)
    assert window_settings(new) == new
    old.update(height=480, agenda_open=True)
    assert window_settings(old)['height'] == 452


def test_transparency_saved_separately_and_only_active_mode_applied(tmp_path):
    mini = MiniWindow(Mock(), tmp_path / 'mini.json')
    mini.win = Mock()
    mini.active = True
    with patch('app.desktop._invoke', side_effect=lambda win, fn: fn()):
        mini.set_transparency('mini', 40)
        assert mini.win.native.Opacity == 0.6
        mini.set_transparency('main', 15)
        assert mini.win.native.Opacity == 0.6
        mini.active = False
        mini.apply_opacity()
        assert mini.win.native.Opacity == 0.85
    restored = MiniWindow(Mock(), mini.path)
    assert restored.settings['transparency_mini'] == 40
    assert restored.settings['transparency_main'] == 15


def test_transparency_validation(tmp_path):
    import pytest
    mini = MiniWindow(Mock(), tmp_path / 'mini.json')
    for mode, value in [('mini', -1), ('main', 71), ('main', True), ('mini', '50'), ('other', 10)]:
        with pytest.raises(ValueError):
            mini.set_transparency(mode, value)
    assert window_settings({'transparency_main': 200})['transparency_main'] == 70
    assert window_settings({'transparency_mini': 'bad'})['transparency_mini'] == 0


def test_native_taskbar_hidden_only_in_mini_mode(tmp_path):
    import sys
    from types import SimpleNamespace
    class Size:
        def __init__(self, w, h): self.Width, self.Height = w, h
    class Rectangle:
        def __init__(self, x, y, w, h): self.X, self.Y, self.Width, self.Height = x, y, w, h
    area = SimpleNamespace(Left=0, Top=0, Right=1920, Bottom=1080, Width=1920, Height=1080)
    forms = SimpleNamespace(FormWindowState=SimpleNamespace(Maximized='Maximized'),
                            FormBorderStyle=SimpleNamespace(**{'None': 'None', 'Sizable': 'Sizable'}),
                            Screen=SimpleNamespace(FromRectangle=lambda r: SimpleNamespace(WorkingArea=area)))
    modules = {'System.Drawing': SimpleNamespace(Rectangle=Rectangle, Size=Size),
               'System.Windows.Forms': forms}
    mini = MiniWindow(Mock(), tmp_path / 'mini.json')
    mini.win = Mock()
    mini.win.native = SimpleNamespace(_scale=1, Left=100, Top=100, ShowInTaskbar=True)
    shown = []
    mini._set_taskbar = lambda f, show: shown.append(show)
    with patch.dict(sys.modules, modules), patch('app.desktop._invoke', side_effect=lambda win, fn: fn()):
        mini.apply_bounds(dict(x=100, y=100, width=280, height=292), True)
        assert shown == [False]
        mini.apply_bounds(dict(x=100, y=100, width=1200, height=800), False)
        assert shown == [False, True]


def test_taskbar_falls_back_to_show_in_taskbar(tmp_path):
    from types import SimpleNamespace
    mini = MiniWindow(Mock(), tmp_path / 'mini.json')
    f = SimpleNamespace(ShowInTaskbar=True, Handle=None)   # Handle 이 없어 ITaskbarList 가 실패
    mini._set_taskbar(f, False)
    assert f.ShowInTaskbar is False
    mini._set_taskbar(f, True)
    assert f.ShowInTaskbar is True


def test_close_to_setting_saved_and_validated(tmp_path):
    import pytest
    mini = MiniWindow(Mock(), tmp_path / 'mini.json')
    assert mini.settings['close_to'] == 'mini'   # 기본: 미니 창으로
    mini.set_close_to('tray')
    assert MiniWindow(Mock(), mini.path).settings['close_to'] == 'tray'
    with pytest.raises(ValueError):
        mini.set_close_to('quit')
    assert window_settings({'close_to': 'x'})['close_to'] == 'mini'


def test_closing_large_window_switches_to_mini_when_chosen(tmp_path):
    from app.desktop import Desk
    desk = Desk.__new__(Desk)
    desk.quitting, desk.tray, desk.win = False, object(), Mock()
    desk.mini = MiniWindow(desk, tmp_path / 'mini.json')
    desk.mini.show = Mock()
    desk.mini.set_close_to('mini')
    assert desk.on_closing() is False
    import time; time.sleep(0.1)
    desk.mini.show.assert_called_once()
    desk.win.hide.assert_not_called()


def test_hotkeys_open_large_or_mini(tmp_path):
    from app.desktop import Desk
    desk = Desk.__new__(Desk)
    desk.quitting, desk.tray, desk.win = False, object(), Mock()
    desk.mini = Mock(active=True)
    desk.show = Mock()
    desk._in_front = lambda: True
    desk.toggle()                      # 미니 모드에서 '큰 창 열기' → 큰 창으로 바꾼다 (숨기지 않는다)
    desk.mini.open_main.assert_called_once()
    desk.win.hide.assert_not_called()
    desk.set_hidden = Mock()
    desk.toggle_mini()                 # 미니 창이 맨 앞 → 트레이로
    desk.win.hide.assert_called_once()
    desk.mini.active = False
    desk._in_front = lambda: True
    desk.toggle_mini()                 # 큰 창일 때 '미니 창 열기' → 미니로
    desk.mini.show.assert_called_once()
