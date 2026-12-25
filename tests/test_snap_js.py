import json
import shutil
import subprocess
from pathlib import Path

import pytest

WEB = Path(__file__).resolve().parents[1] / "prismix" / "web"


def delta(**kw):
    script = f"const {{ snapDelta }} = await import({str(WEB / 'snap.js')!r}); console.log(JSON.stringify(snapDelta({json.dumps(kw)})));"
    out = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, timeout=30, check=True)
    return json.loads(out.stdout.strip().splitlines()[-1])


AREA = {"areaTop": 60, "areaBottom": 700}


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_a_scroll_down_that_stops_with_the_block_cut_at_the_bottom_brings_up_the_rest():
    assert delta(top=300, bottom=820, dir=1, **AREA) == 120  # 120 px of it hang below the area


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_it_never_pulls_the_block_past_its_own_top():
    assert delta(top=200, bottom=900, dir=1, **AREA) == 140  # a block taller than the area: top to the area's top, no further


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_a_scroll_up_that_stops_with_the_head_cut_off_brings_it_down():
    assert delta(top=-80, bottom=560, dir=-1, **AREA) == -140


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_it_leaves_the_page_alone_when_the_block_is_wholly_in_view_mostly_elsewhere_or_the_move_was_the_other_way():
    assert delta(top=70, bottom=690, dir=1, **AREA) == 0  # all in view
    assert delta(top=650, bottom=1250, dir=1, **AREA) == 0  # barely on screen: the user is somewhere else
    assert delta(top=300, bottom=820, dir=-1, **AREA) == 0  # leaving upward, not arriving
    assert delta(top=-300, bottom=300, dir=1, **AREA) == 0  # scrolled past it, reading what is below
    assert delta(top=480, bottom=1100, dir=1, **AREA) == 0  # a step longer than the area allows is not a nudge


def seat(**kw):
    script = f"const {{ seatDelta }} = await import({str(WEB / 'snap.js')!r}); console.log(JSON.stringify(seatDelta({json.dumps(kw)})));"
    out = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, timeout=30, check=True)
    return json.loads(out.stdout.strip().splitlines()[-1])


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_playing_brings_the_followed_pane_between_the_top_bar_and_the_dock():
    assert seat(top=300, bottom=800, blockTop=250, blockBottom=810, **AREA) == 190  # the whole block fits: header included
    assert seat(top=110, bottom=690, blockTop=60, blockBottom=700, **AREA) == 0  # already in view
    assert seat(top=500, bottom=900, blockTop=200, blockBottom=910, **AREA) == 320  # the block is too tall: its pane goes to the middle
    assert seat(top=0, bottom=760, blockTop=-100, blockBottom=770, **AREA) == 0  # a pane taller than the area already fills it


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_scrolling_down_into_a_block_cut_at_both_ends_never_pulls_the_page_back_up():
    assert delta(top=20, bottom=900, dir=1, **AREA) == 0
