import base64

import pytest

from app.feeds import normalize

CID = "ZmQyNGFmMGNlYWMxZGU3OWM4NDJjZWIyZWQ5MDA5ZjExODEwZGIzNjY5YmNiNzkwZGM1OGFmYzVkY2FjZTg5Y0Bncm91cC5jYWxlbmRhci5nb29nbGUuY29t"
ID = "fd24af0ceac1de79c842ceb2ed9009f11810db3669bcb790dc58afc5dcace89c@group.calendar.google.com"


def test_cid_link():
    assert base64.b64decode(CID).decode() == ID
    url, guessed = normalize(f"https://calendar.google.com/calendar/u/0?cid={CID}")
    assert guessed and url == "https://calendar.google.com/calendar/ical/" + ID.replace("@", "%40") + "/public/basic.ics"


def test_other_forms():
    assert normalize("webcal://example.com/a.ics") == ("https://example.com/a.ics", False)
    assert normalize(ID)[1] is True
    ics = "https://calendar.google.com/calendar/ical/x%40y/private-abc/basic.ics"
    assert normalize(ics) == (ics, False)


def test_bad():
    with pytest.raises(ValueError):
        normalize("   ")
    with pytest.raises(ValueError):
        normalize("https://calendar.google.com/calendar/u/0/r")
