# Quick Menu (EU4-style Macrobuilder) for EU5

Press **B** for one menu with buildings, raw goods, armies, ships, towns and provinces, like in EU4.

Works with any set of mods and in any playset position: it only adds its own files and replaces none of the game's.
Buildings, raw goods (RGO), land units and ships are picked right in the menu.
Buildings and raw goods show their price and the monthly income of one more level in your best location for them. The market filter
at the top limits this, and the places offered for building, to one market. In every category the most profitable come
first.
The towns tab lists all towns and cities with their urban rights, and the locations that can become a town or a city. Buildings, raw goods, towns and provinces can be searched by name.
The provinces tab lists where control, development, recovery, integration, conversion or assimilation is worth it most,
marks those already worked on, and sends a cabinet member there.
The diplomacy tab is work in progress and closed for now.
Buildings and units from DLC are listed if you own it, but the mod needs no DLC. Units from other mods are not listed (use the "Templates and all units"
button for them); their buildings are under "Other buildings".

With units selected, B still reorganizes them. The key follows the game's "Reorganize units" binding.

## Install

Download this repository and put its folder into
`Documents/Paradox Interactive/Europa Universalis V/mod/`, then enable the mod in the game's mod menu.

## Development

The repository root is the mod itself, so most files can be edited directly:

- `in_game/gui/edm_drawer.gui` - the window, its tabs and the hotkey
- `in_game/common/scripted_guis/` - actions the window runs
- `main_menu/localization/` - texts; English and Russian are written by hand

`tools/build.mjs` (needs Node.js and the game) generates the rest: the `edm_generated_*` files with the building
categories, unit lists and the conditions for towns, and copies of the English texts for untranslated languages. It also checks the mod for mistakes.

- Check and regenerate: `node tools/build.mjs`
- Same, then copy to the game's mod folder: `node tools/build.mjs --install`

The script cannot catch everything. With the game running in `-debug_mode`, installed changes reload at once and
mistakes in the window show up in `logs/error.log`.

Run it after every game update. If Steam is not in the default folder, set `EU5_STEAM` to its `steamapps` folder.

## License

[MIT](LICENSE)
