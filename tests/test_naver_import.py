from app.naver_import import allowed_page


def test_category_window_navigation():
    assert allowed_page("https://calendar.naver.com/main")
    assert allowed_page("https://nid.naver.com/nidlogin.login")
    for url in ("http://calendar.naver.com", "https://calendar.naver.com.example.org",
                "https://calendar.naver.com:1234/", "file:///local", "https://[bad"):
        assert not allowed_page(url)
