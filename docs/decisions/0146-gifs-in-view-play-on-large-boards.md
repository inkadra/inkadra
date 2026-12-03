# 0146 · GIFs in view play on large boards, a few at a time

Accepted, 2026-12-03.

## Context

Since moving thumbnails came in (#126), a board with more than 60 cards (`LARGE_BOARD`) kept
every GIF and animated WebP on its poster until the card was hovered or selected, so that a
large board never decoded all of its animations at once. The guard was a precaution, never
measured, and people read it as autoplay being broken on their larger boards (in-app report 32).

Measured on a board of 120 cards with 24 moving pictures at 100% in headless Chromium (no GPU),
CPU time of the browser over 5 idle seconds: about 0.3 s with posters only, about 1.7 s with 8
playing and about 7.4 s with the 20 in view all playing. The frame rate held 60 fps at rest in
all three; panning had its longest frames without a cap. The cost grows with the number of
pictures playing, not with the size of the board.

## Decision

On a large board the canvas picks which moving pictures play (`playingPictures`): image cards
placed on the canvas, in view (not the overscan), at least 120 px wide on screen, the largest
area in view first and then the nearest the middle of the view, 8 at most. A picture already
playing is favoured while it stays in view (it keeps playing down to 80% of the threshold and
its area in view counts one and a half times), so a small pan or zoom does not switch it off
and restart it. Hovered and selected cards play anyway; `prefers-reduced-motion` still keeps
every poster. Boards of 60 cards or fewer play every picture, as before.

Pictures inside a column or group, and those in the Unsorted tray, keep the old rule (hover or
selection) on a large board: the canvas has no canvas-space rect for them without measuring the
page.
