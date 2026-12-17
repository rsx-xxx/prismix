import json

from prismix import chordsites, tabs

AMDM_SEARCH = """<td class="artist_name">
<a href="https://amdm.ru/akkordi/noize_mc/" class="artist">Noize MC</a> —
<a href="https://amdm.ru/akkordi/noize_mc/95888/vselennaya_beskonechna/"   class="artist">Вселенная бесконечна</a></td>"""
AMDM_PAGE = """<span itemprop="byArtist">Noize MC</span> - <span itemprop="name">Вселенная бесконечна</span>
<pre itemprop="chordsBlock" class="x"><div class="podbor__chord" data-chord="C"><span>C</span></div> <div data-chord="Cmaj7*">x</div>
<div data-chord="G6">x</div> <div data-chord="E5">x</div> <div data-chord="Am">x</div></pre>"""


def test_amdm_search_and_page():
    got = chordsites.amdm_results(AMDM_SEARCH)
    assert got == [{"artist": "Noize MC", "title": "Вселенная бесконечна", "url": "https://amdm.ru/akkordi/noize_mc/95888/vselennaya_beskonechna/"}]
    sheet = chordsites.amdm_sheet(AMDM_PAGE, got[0]["url"])
    assert sheet["chords"] == ["C", "Cmaj7*", "G6", "E5", "Am"] and sheet["site"] == "amdm" and sheet["title"] == "Вселенная бесконечна"
    assert [tabs.parse_chord(c) for c in sheet["chords"]] == [(0, "maj"), (0, "maj7"), (7, "maj6"), (4, "maj"), (9, "min")]
    assert chordsites.amdm_sheet("<pre>nothing</pre>", "u") is None


def test_ultimate_guitar_keeps_only_chord_pages():
    import html

    def page(data):
        return f'<div class="js-store" data-content="{html.escape(json.dumps({"store": {"page": {"data": data}}}))}"></div>'

    search = page({"results": [{"type": "Chords", "artist_name": "A", "song_name": "S", "tab_url": "https://tabs.ultimate-guitar.com/tab/1"},
                               {"type": "Pro", "artist_name": "A", "song_name": "S", "tab_url": "https://x/2"}]})
    assert [r["url"] for r in chordsites.ug_results(search)] == ["https://tabs.ultimate-guitar.com/tab/1"]
    tab = page({"tab": {"artist_name": "A", "song_name": "S"}, "tab_view": {"wiki_tab": {"content": "[ch]Am[/ch] [ch]G[/ch]\n[ch]C[/ch] [ch]E7[/ch]"}}})
    assert chordsites.ug_sheet(tab, "u")["chords"] == ["Am", "G", "C", "E7"]


def test_lookup_uses_another_site_when_songsterr_has_no_sheet(tmp_path, monkeypatch):
    from prismix import analysis, library

    monkeypatch.setattr(library, "LIBRARY_DIR", tmp_path)
    vid = "dQw4w9WgXcQ"
    (tmp_path / vid).mkdir()
    (tmp_path / vid / "info.json").write_text(json.dumps({"id": vid, "title": "A - S", "duration": 100}))
    names = ["Am", "C", "G", "E7"] * 6
    detected = [{"r": r, "q": q, "b": i, "d": 1} for i, (r, q) in enumerate([(9, "min"), (0, "maj"), (7, "maj"), (4, "maj")] * 6)]
    monkeypatch.setattr(analysis, "read_structure", lambda v: {"chords": detected, "bars": [0]})
    monkeypatch.setattr(tabs, "find_song", lambda info: (_ for _ in ()).throw(tabs.TabsError("none")))
    monkeypatch.setattr(chordsites, "find_sheets", lambda g, n: [{"site": "amdm", "url": "https://amdm.ru/x/", "artist": "A", "title": "S", "chords": names}])
    got = tabs.lookup(vid)
    assert got["source"] == "amdm" and got["similarity"] > 0.9 and got["url"] == "https://amdm.ru/x/"


def test_find_matches_a_latin_channel_name_to_a_cyrillic_artist(monkeypatch):
    queries = []

    def fake_get(url, timeout=15):
        queries.append(url)
        # the phrase search finds nothing; the title alone does
        return "RESULTS" if url.endswith("%D0%BD%D0%B0%20%D1%81%D0%B8%D1%80%D0%B5%D0%BD%D0%B5%D0%B2%D0%BE%D0%B9%20%D0%BB%D1%83%D0%BD%D0%B5") else "EMPTY"

    monkeypatch.setattr(chordsites, "_get", fake_get)
    def rows(page):
        return [{"artist": "Леонид Агутин", "title": "На сиреневой луне", "url": "u1"}] if page == "RESULTS" else []

    def sheet(page, url):
        return {"site": "amdm", "url": url, "artist": "", "title": "", "chords": ["C", "G", "Am", "F"]}

    got = chordsites._find("https://x/?q={q}", rows, sheet, "amdm", [("leonid agutin", "на сиреневой луне")], tabs._norm)
    assert [g["url"] for g in got] == ["u1"] and len(queries) == 2
