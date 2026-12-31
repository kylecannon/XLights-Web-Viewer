// The colour names xlColor::SetFromString looks up, as [name, 0xrrggbb]. The
// tables are text, one "rrggbb name" a row, to keep the first load small.
function rows(table: string): [string, number][] {
  return table
    .trim()
    .split('\n')
    .map((row) => [row.slice(7), Number.parseInt(row, 16)]);
}

// port of src-core/utils/Color.cpp:23 NAME_MAP
// A std::map: matched on the exact name, case and all.
export const NAME_MAP: ReadonlyMap<string, number> = new Map(
  rows(`
ffffff White
ffffff WHITE
000000 Black
000000 BLACK
0000ff Blue
0000ff BLUE
00ffff Cyan
00ffff CYAN
00ff00 Green
00ff00 GREEN
ff00ff MAGENTA
ff00ff Magenta
ff0000 RED
ff0000 Red
ffff00 YELLOW
ffff00 Yellow
70db93 AQUAMARINE
9f5f9f BLUE VIOLET
a52a2a BROWN
5f9f9f CADET BLUE
ff7f00 CORAL
42426f CORNFLOWER BLUE
2f2f2f DARK GREY
2f4f2f DARK GREEN
4f4f2f DARK OLIVE GREEN
9932cc DARK ORCHID
6b238e DARK SLATE BLUE
2f4f4f DARK SLATE GREY
7093db DARK TURQUOISE
545454 DIM GREY
8e2323 FIREBRICK
238e23 FOREST GREEN
cc7f32 GOLD
dbdb70 GOLDENROD
93db70 GREEN YELLOW
808080 GREY
4f2f2f INDIAN RED
9f9f5f KHAKI
bfd8d8 LIGHT BLUE
c0c0c0 LIGHT GREY
8f8fbc LIGHT STEEL BLUE
32cc32 LIME GREEN
ff77ff LIGHT MAGENTA
8e236b MAROON
32cc99 MEDIUM AQUAMARINE
646464 MEDIUM GREY
3232cc MEDIUM BLUE
6b8e23 MEDIUM FOREST GREEN
eaeaad MEDIUM GOLDENROD
9370db MEDIUM ORCHID
426f42 MEDIUM SEA GREEN
7f00ff MEDIUM SLATE BLUE
7fff00 MEDIUM SPRING GREEN
70dbdb MEDIUM TURQUOISE
db7093 MEDIUM VIOLET RED
2f2f4f MIDNIGHT BLUE
23238e NAVY
cc3232 ORANGE
ff007f ORANGE RED
db70db ORCHID
8fbc8f PALE GREEN
ffc0cb PINK
eaadea PLUM
b000ff PURPLE
6f4242 SALMON
238e6b SEA GREEN
8e6b23 SIENNA
3299cc SKY BLUE
007fff SLATE BLUE
00ff7f SPRING GREEN
236b8e STEEL BLUE
db9370 TAN
d8bfd8 THISTLE
adeaea TURQUOISE
4f2f4f VIOLET
cc3299 VIOLET RED
d8d8bf WHEAT
99cc32 YELLOW GREEN
`),
);

// port of src-core/utils/Color.cpp:335 namedColours
// Searched in order when NAME_MAP has no exact match; the first name equal
// ignoring ASCII case wins (FindColourByName, Color.cpp:490).
export const NAMED_COLOURS: readonly (readonly [string, number])[] = rows(`
cd5c5c Indian Red
f08080 Light Coral
fa8072 Salmon
e9967a Dark Salmon
ffa07a Light Salmon
dc143c Crimson
ff0000 Red
b22222 Fire Brick
8b0000 Dark Red
ffc0cb Pink
ffb6c1 Light Pink
ff69b4 Hot Pink
ff1493 Deep Pink
c71585 Medium Violet Red
db7093 Pale Violet Red
ffa07a Light Salmon
ff7f50 Coral
ff6347 Tomato
ff4500 Orange Red
ff8c00 Dark Orange
ffa500 Orange
ffd700 Gold
ffff00 Yellow
ffffe0 Light Yellow
fffacd Lemon Chiffon
fafad2 Light Goldenrod Yellow
ffefd5 Papaya Whip
ffe4b5 Moccasin
ffdab9 PeachPuff
eee8aa Pale Goldenrod
f0e68c Khaki
bdb76b Dark Khaki
e6e6fa Lavender
d8bfd8 Thistle
dda0dd Plum
ee82ee Violet
da70d6 Orchid
ff00ff Magenta
ba55d3 Medium Orchid
9370db Medium Purple
663399 Rebecca Purple
8a2be2 Blue Violet
9400d3 Dark Violet
9932cc Dark Orchid
8b008b Dark Magenta
800080 Purple
4b0082 Indigo
6a5acd Slate Blue
483d8b Dark Slate Blue
7b68ee Medium Slate Blue
adff2f Green Yellow
7fff00 Chartreuse
7cfc00 Lawn Green
00ff00 Green
32cd32 Lime Green
98fb98 Pale Green
90ee90 Light Green
00fa9a Medium Spring Green
00ff7f Spring Green
3cb371 Medium Sea Green
2e8b57 Sea Green
228b22 Forest Green
008000 Dark Green
006400 Darker Green
9acd32 Yellow Green
6b8e23 Olive Drab
808000 Olive
556b2f Dark Olive Green
66cdaa Medium Aquamarine
8fbc8b Dark Sea Green
20b2aa Light Sea Green
008b8b Dark Cyan
008080 Teal
00ffff Cyan
e0ffff Light Cyan
afeeee Pale Turquoise
7fffd4 Aquamarine
40e0d0 Turquoise
48d1cc Medium Turquoise
00ced1 Dark Turquoise
5f9ea0 Cadet Blue
4682b4 Steel Blue
b0c4de Light Steel Blue
b0e0e6 Powder Blue
add8e6 Light Blue
87ceeb Sky Blue
87cefa Light Sky Blue
00bfff Deep Sky Blue
1e90ff Dodger Blue
6495ed Cornflower Blue
7b68ee Medium Slate Blue
4169e1 Royal Blue
0000ff Blue
0000cd Medium Blue
00008b Dark Blue
000080 Navy
191970 Midnight Blue
fff8dc Cornsilk
ffebcd Blanched Almond
ffe4c4 Bisque
ffdead Navajo White
f5deb3 Wheat
deb887 Burly Wood
d2b48c Tan
bc8f8f Rosy Brown
f4a460 Sandy Brown
daa520 Goldenrod
b8860b Dark Goldenrod
cd853f Peru
d2691e Chocolate
8b4513 Saddle Brown
a0522d Sienna
a52a2a Brown
800000 Maroon
ffffff White
fffafa Snow
f0fff0 Honey Dew
f5fffa Mint Cream
f0ffff Azure
f0f8ff Alice Blue
f8f8ff Ghost White
f5f5f5 White Smoke
fff5ee Sea Shell
f5f5dc Beige
fdf5e6 Old Lace
fffaf0 Floral White
fffff0 Ivory
faebd7 Antique White
faf0e6 Linen
fff0f5 Lavender Blush
ffe4e1 Misty Rose
dcdcdc Gainsboro
d3d3d3 Light Gray
c0c0c0 Silver
a9a9a9 Dark Gray
808080 Gray
696969 Dim Gray
778899 Light Slate Gray
708090 Slate Gray
2f4f4f Dark Slate Gray
000000 Black
`);
