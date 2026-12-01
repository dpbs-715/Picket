# dmgbuild runs this file with the -D options available in defines.
format = "UDZO"
files = [defines["app"]]
symlinks = {"Applications": "/Applications"}

# Allow 32 pt for Finder's title bar above the 600 × 400 pt background.
background = defines["background"]
window_rect = ((120, 120), (600, 432))
icon_size = 112
text_size = 14
icon_locations = {"Picket.app": (156, 205), "Applications": (444, 205)}
