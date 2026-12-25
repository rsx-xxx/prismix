import json

from prismix import library, lyrics


def test_parse_lrc_handles_multiple_stamps_and_fractions():
    out = lyrics.parse_lrc("[ar:x]\n[00:01.5] one\n[01:02.25][00:30.00]two\n[00:40.00]")
    assert [(round(x["t"], 2), x["text"]) for x in out] == [(1.5, "one"), (30.0, "two"), (40.0, ""), (62.25, "two")]


def test_guess_strips_karaoke_and_uses_channel():
    info = {"title": "Салют, Вера (Караоке)", "channel": "Берегите себя и лес"}
    assert lyrics.guess(info) == ("Берегите себя и лес", "Салют, Вера")


def test_guess_splits_artist_title_and_uses_match_for_untagged_uploads():
    assert lyrics.guess({"title": "Noize MC — Жвачка (Official Music Video)", "channel": "Noize MC"}) == ("Noize MC", "Жвачка")
    info = {"title": "x", "channel": "Uploaded file", "match": {"title": "Artist - Song (Official Video)", "channel": "c"}}
    assert lyrics.guess(info) == ("Artist", "Song")


def test_pick_prefers_synced_and_close_duration():
    hits = [
        {"trackName": "Салют, вера", "duration": 192, "plainLyrics": "a"},
        {"trackName": "Салют, вера", "duration": 193, "syncedLyrics": "[00:01.00] a"},
        {"trackName": "Салют, вера", "duration": 400, "syncedLyrics": "[00:01.00] a"},
        {"trackName": "Other song", "duration": 192, "syncedLyrics": "[00:01.00] a"},
    ]
    assert lyrics.pick("Салют, Вера", 192, hits) is hits[1]
    assert lyrics.pick("Nothing like it", 192, hits) is None


def _cands(**info):
    return list(lyrics.candidates(info))


def test_cover_detection():
    assert lyrics.is_cover({"title": "Numb (Linkin Park cover)"})
    assert lyrics.is_cover({"title": "Группа крови - кавер"})
    assert lyrics.is_cover({"title": "x", "tags": ["guitar cover"]})
    assert lyrics.is_cover({"title": "x", "description": "Cover of a song"})
    assert not lyrics.is_cover({"title": "Linkin Park - Numb"})


def test_cover_artist_from_description():
    got = _cands(title="Numb | acoustic cover", uploader="Some Guy",
                 description="Cover of the song by Linkin Park - Numb\nsubscribe https://x.y")
    assert ("Linkin Park", "Numb") in got


def test_cover_artist_from_russian_description():
    got = _cands(title="Группа крови (кавер)", uploader="Вася",
                 description="Кавер на песню Кино - Группа крови")
    assert ("Кино", "Группа крови") in got


def test_cover_title_alone_fallback():
    got = _cands(title="Hello (Adele cover)", uploader="Someone")
    assert (None, "Hello") in got
    assert ("Adele", "Hello") in got


def test_candidates_bounded_and_unique():
    got = lyrics.candidates({"title": "A - B (cover)", "description": "original by A - B\n" * 30, "tags": ["t1", "t2"] * 10})
    assert len(got) <= lyrics.MAX_CANDIDATES
    assert len(got) == len(set(got))


def test_heard_match_scores_shared_words():
    hit = {"plainLyrics": "Hello darkness my old friend\nI've come to talk with you again"}
    heard = ["hello", "darkness", "my", "old", "friend", "ive", "come", "to", "talk", "with", "you", "again"]
    assert lyrics.heard_match(heard, hit) > 0.8
    assert lyrics.heard_match(["completely", "different", "words", "about", "something", "else"], hit) < 0.2


def test_find_original_picks_best_matching_lyrics(monkeypatch):
    right = {"id": 1, "trackName": "Sound of Silence", "artistName": "Simon", "plainLyrics": "hello darkness my old friend i have come to talk with you again"}
    wrong = {"id": 2, "trackName": "Sound of Silence", "artistName": "Other", "plainLyrics": "dancing in the moonlight every single night forever"}
    monkeypatch.setattr(lyrics, "_originals", lambda client, info: [wrong, right])
    heard = [{"t": 0, "text": "hello darkness my old friend"}, {"t": 5, "text": "ive come to talk with you again"}]
    hit, score = lyrics.find_original({"title": "Sound of Silence (cover)"}, heard)
    assert hit["id"] == 1 and score > 0.8
    assert lyrics.find_original({"title": "x"}, [{"t": 0, "text": "too short"}]) is None


def test_unofficial_tag_is_not_part_of_the_title():
    info = {"title": "Noize MC - Жвачка (неофициальный).", "channel": "AUTHOR", "duration": 184}
    assert lyrics.guess(info) == ("Noize MC", "Жвачка")
    assert ("Noize MC", "Жвачка") in lyrics.candidates(info)


def test_dash_separated_title_tries_each_part_alone():
    found = _cands(title="Noize MC Lyapis Trubetskoy Capital - и Ляпис Трубецкой - Капитал", channel="Dario J")
    assert (None, "Капитал") in found


def test_looped_whisper_line_is_detected():
    from prismix import transcribe

    assert transcribe._looped("город город город город город город город")
    assert not transcribe._looped("мы идём по городу вместе с тобой")


MAYAK = {
    "title": "Маяк (Live At Resonant Arts)", "channel": "Обстоятельства - Topic", "tags": ["Обстоятельства", "Тося Чайкина"],
    "description": "Provided to YouTube by ONErpm\n\nМаяк (Live At Resonant Arts) · Обстоятельства · Тося Чайкина\n\nLive at Resonant Arts\n",
}


def test_release_tag_is_dropped_from_the_asked_title():
    assert lyrics.candidates(MAYAK)[0] == ("Обстоятельства", "Маяк")


def test_artist_fits_rejects_a_namesake_song_by_another_artist():
    assert lyrics.artist_fits(MAYAK, {"artistName": "Обстоятельства"})
    assert not lyrics.artist_fits(MAYAK, {"artistName": "Sagath"})
    assert lyrics.artist_fits({"title": "x", "channel": "Uploaded file"}, {"artistName": "Anyone"})


def test_title_only_hit_is_kept_only_when_the_sung_words_match(monkeypatch):
    hit = {"artistName": "Sagath", "plainLyrics": "водная гладь успокоится боль под нею укроется " * 3}

    def sung(text):
        return {"lines": [{"text": text}]}

    monkeypatch.setattr(lyrics.transcribe, "transcribe", lambda *_: sung("от больших ветров сквозь злые волны я слышу голос"))
    assert lyrics.sung_by_hit("v", MAYAK, hit)[0] is False
    monkeypatch.setattr(lyrics.transcribe, "transcribe", lambda *_: sung("водная гладь успокоится боль под нею укроется"))
    assert lyrics.sung_by_hit("v", MAYAK, hit)[0] is True


def test_guess_drops_release_tags_that_sit_outside_brackets():
    # YouTube spells the й as и plus a combining breve, which LRCLIB does not match
    title = "Король и Шут - Проклятый старый дом [Official video] HD Remastered".replace("й", "и\u0306")
    info = {"title": title, "channel": "ХИТ ЗА ХИТОМ!"}
    assert lyrics.guess(info) == ("Король и Шут", "Проклятый старый дом")
    assert lyrics.guess({"title": "Queen - Full Moon Official Video 4K", "channel": "x"})[1] == "Full Moon"


def test_words_timed_by_an_older_aligner_are_timed_again(tmp_path, monkeypatch):
    monkeypatch.setattr(library, "video_dir", lambda v: tmp_path)
    monkeypatch.setattr(library, "read_info", lambda v: {"id": v, "title": "t"})
    old = [{"t": float(k), "e": k + 1.0, "ws": [float(k)], "we": [k + 1.0], "text": f"word{k}", "sec": "Verse"} for k in range(3)]
    path = tmp_path / "lyrics.json"
    path.write_text(json.dumps({"version": lyrics.SCHEMA, "source": "genius", "synced": True, "lines": old}))
    calls = []

    def align_again(video_id, texts):
        calls.append(texts)
        return [{"t": k + 10.0, "e": k + 11.0, "ws": [k + 10.0], "we": [k + 11.0]} for k in range(len(texts))]

    monkeypatch.setattr(lyrics.align, "align", align_again)
    got = lyrics.lookup("abc")
    assert [ln["t"] for ln in got["lines"]] == [10, 11, 12] and got["lines"][0]["sec"] == "Verse" and got["source"] == "genius"
    assert lyrics.lookup("abc") == got and len(calls) == 1


def test_old_timing_stays_when_it_cannot_be_redone(tmp_path, monkeypatch):
    monkeypatch.setattr(library, "video_dir", lambda v: tmp_path)
    monkeypatch.setattr(library, "read_info", lambda v: {"id": v, "title": "t"})
    old = {"version": lyrics.SCHEMA, "synced": True, "lines": [{"t": 1.0, "ws": [1.0], "we": [2.0], "text": "word"}]}
    (tmp_path / "lyrics.json").write_text(json.dumps(old))

    def fail(*a):
        raise lyrics.align.AlignError("no model")

    monkeypatch.setattr(lyrics.align, "align", fail)
    assert lyrics.lookup("abc") == old
