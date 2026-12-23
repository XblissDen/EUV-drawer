// The project root is the mod itself. This script:
//   1. regenerates the files that depend on the game version (edm_generated_*) and untranslated texts,
//   2. checks the mod for mistakes,
//   3. with --install, copies it to the game's mod folder.
// Hand-written files are never changed.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const STEAM = process.env.EU5_STEAM ?? 'C:/Program Files (x86)/Steam/steamapps';
const EU5 = `${STEAM}/common/Europa Universalis V`;
const GAME = `${EU5}/game`;
const MOD_ID = 'eu5_drawer';
const MOD_DIRS = ['.metadata', 'in_game', 'main_menu', 'loading_screen']; // everything that belongs to the mod
const USER_DIR = path.join(os.homedir(), 'Documents/Paradox Interactive/Europa Universalis V');
const BOM = '\uFEFF';

const read = f => fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const stripComments = s => s.replace(/"[^"\n]*"|#[^\n]*/g, m => (m[0] === '#' ? '' : m));
const write = (rel, text) => {
  const f = path.join(ROOT, rel);
  const data = BOM + text;
  if (fs.existsSync(f) && fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n') === data) return;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, data);
  console.log(`  updated ${rel}`);
};
// Relative paths of all files under dir; an absent dir is just empty.
const listFiles = dir => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).filter(f => fs.statSync(path.join(dir, f)).isFile()) : []);
const modFiles = base => MOD_DIRS.flatMap(d => listFiles(path.join(base, d)).map(f => path.join(d, f)));

// ---------- 1. Buildings by category ----------
// Script has no "category of this building type" trigger, so the category lists come from the game files.
// They are shown in two columns, like in EU4, split so that both come out about equally tall.
const COLUMNS = [
  ['basic_industry', 'government', 'infrastructure', 'trade', 'military', 'naval', 'defense', 'weapons_industry'],
  ['consumer_goods', 'rgo_building', 'rgo_enhancement', 'cultural', 'village', 'religious', 'colonial', 'estate'],
].map(column => column.map(c => `${c}_category`));
const CATEGORIES = COLUMNS.flat();

// Folders with game content: the base game, then every DLC. `dlc` is the name the has_dlc trigger knows it by.
const CONTENT = [{ root: GAME, dlc: null }, ...fs.readdirSync(`${GAME}/dlc`).sort().flatMap(d => {
  const info = fs.readdirSync(`${GAME}/dlc/${d}`).find(f => f.endsWith('.dlc.json'));
  return info ? [{ root: `${GAME}/dlc/${d}`, dlc: JSON.parse(read(`${GAME}/dlc/${d}/${info}`)).name }] : [];
})];

// Top-level entries of a script folder with their simple "key = value" fields. The blocks named in `blocks` are
// kept too, as one line of script.
function readDatabase(folder, blocks = []) {
  const entries = [];
  for (const { dir, dlc } of CONTENT.map(c => ({ dir: `${c.root}/in_game/common/${folder}`, dlc: c.dlc })).filter(c => fs.existsSync(c.dir)))
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.txt') && f !== 'readme.txt').sort()) {
    let depth = 0, entry = null, block = null;
    for (const line of stripComments(read(`${dir}/${file}`)).split('\n')) {
      if (depth === 0) {
        const m = line.match(/^\s*(\w+)\s*=\s*\{/);
        if (m) entries.push(entry = { name: m[1], dlc });
        else if (line.includes('{')) entry = {}; // INJECT:x and the like: read, but not an entry of its own
      } else if (depth === 1) {
        const m = line.match(/^\s*(\w+)\s*=\s*"?([\w.:-]+)/);
        if (m) entry[m[1]] = m[2];
        const start = line.match(/^\s*(\w+)\s*=\s*\{/);
        if (start && blocks.includes(start[1])) { block = start[1]; entry[block] = ''; }
      }
      depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
      if (block) entry[block] += line + ' ';
      if (block && depth === 1) {
        entry[block] = entry[block].replace(/\s+/g, ' ').trim().replace(/^\w+ = \{ ?/, '').replace(/ ?\}$/, '');
        block = null;
      }
    }
    if (depth !== 0) throw new Error(`Unbalanced braces while reading ${file}`);
  }
  return entries;
}

function readBuildings() {
  const byCat = Object.fromEntries(CATEGORIES.map(c => [c, []]));
  const estateOnly = [];
  const all = readDatabase('building_types');
  for (const building of all) {
    const { name, category, estate } = building;
    if (estate) estateOnly.push(building);
    else if (byCat[category]) byCat[category].push(building);
    else console.warn(`  note: ${name} has category "${category}", it will appear under "Other"`);
  }
  return { byCat, estateOnly, total: all.length, used: CATEGORIES.filter(c => byCat[c].length) };
}

// ---------- 1b. Units ----------
// The order units are listed in.
const UNIT_CATEGORIES = {
  army: ['army_light_infantry', 'army_heavy_infantry', 'army_light_cavalry', 'army_heavy_cavalry', 'army_artillery', 'army_auxiliary'],
  navy: ['navy_galley', 'navy_light_ship', 'navy_heavy_ship', 'navy_transport'],
};

function readUnits() {
  const LOCATION_RULES = ['location_potential', 'location_trigger'];
  const all = readDatabase('unit_types', LOCATION_RULES);
  const byName = new Map(all.map(u => [u.name, u]));
  // copy_from hands down everything the unit does not define itself
  const field = (u, key) => u?.[key] ?? (u?.copy_from ? field(byName.get(u.copy_from), key) : undefined);
  const categoryOf = u => field(u, 'category');
  // Conditions on a location where the unit is recruited. In the game's files root is that location.
  const locationRules = u => LOCATION_RULES.map(k => field(u, k)).filter(Boolean).map(r => r.replace(/\broot\b/g, 'scope:edm_location'));
  const categoryDemand = new Map(readDatabase('unit_categories').map(c => [c.name, c.construction_demand]));
  const recruitable = u => u.buildable !== 'no'; // the rest are templates and levies
  const successors = u => {
    const seen = new Set(), queue = [u.upgrades_to, u.upgrades_to_only];
    while (queue.length) {
      const next = byName.get(queue.pop());
      if (!next || next === u || seen.has(next)) continue;
      seen.add(next); queue.push(next.upgrades_to, next.upgrades_to_only);
    }
    return [...seen].filter(recruitable);
  };
  const pick = categories => categories.flatMap(c => {
    const units = all.filter(u => recruitable(u) && categoryOf(u) === c);
    return [...units.filter(u => u.is_special !== 'yes'), ...units.filter(u => u.is_special === 'yes')];
  }).map(u => ({
    name: u.name, dlc: u.dlc,
    // A base game unit does not wait for a DLC one: that name may not exist
    newer: successors(u).filter(n => !n.dlc || n.dlc === u.dlc).map(n => n.name), rules: locationRules(u), category: categoryOf(u),
    demand: field(u, 'construction_demand') ?? categoryDemand.get(categoryOf(u)),
  }));
  const lost = all.filter(u => recruitable(u) && !Object.values(UNIT_CATEGORIES).flat().includes(categoryOf(u)));
  if (lost.length) throw new Error(`Units with an unknown category: ${lost.map(u => u.name).join(', ')}`);
  return { army: pick(UNIT_CATEGORIES.army), navy: pick(UNIT_CATEGORIES.navy) };
}

// ---------- 1c. Unit prices ----------
// The game has no function for the final price outside its own recruitment panel, but shows how it gets there:
//   base price * (1 + build cost modifier) * (1 + market impact)
// Market impact is the average of (price / default price - 1) over the goods needed, weighted by their amounts, with
// every good limited to MIN/MAX_PRICE_IMPACT. The window takes the base price from SubUnitType.GetRawCost.
function readPrices(units) {
  const defines = fs.readdirSync(`${GAME}/loading_screen/common/defines`).filter(f => f.endsWith('.txt'))
    .map(f => stripComments(read(`${GAME}/loading_screen/common/defines/${f}`))).join('\n');
  const define = name => defines.match(new RegExp(`\\b${name}\\s*=\\s*(-?[\\d.]+)`))?.[1] ?? (() => { throw new Error(`Define not found: ${name}`); })();
  const defaults = new Map(readDatabase('goods').map(g => [g.name, g.default_market_price]));
  const all = new Map(readDatabase('goods_demand').map(({ name, dlc, category, ...goods }) => [name, goods]));

  const demands = {}; // demand -> [[good, amount], ...]
  for (const { name, demand } of [...units.army, ...units.navy]) {
    if (!all.has(demand)) throw new Error(`${name}: unknown construction demand "${demand}"`);
    demands[demand] = Object.entries(all.get(demand)).map(([good, amount]) => {
      if (!(Number(defaults.get(good)) > 0 && Number(amount) > 0)) throw new Error(`${demand}: no price or amount for "${good}"`);
      return [good, amount];
    });
  }
  const goods = [...new Set(Object.values(demands).flat().map(([g]) => g))].map(g => [g, defaults.get(g)]);
  return { min: define('MIN_PRICE_IMPACT'), max: define('MAX_PRICE_IMPACT'), demands, goods };
}

// ---------- 2. Script ----------
const listName = c => `edm_${c}`;

// One list of buildings, one "if" each
const moveBuildings = (names, target) => names.map(type =>
  `\tif = {\n\t\tlimit = { is_target_in_variable_list = { name = edm_other target = building_type:${type} } }\n`
  + `\t\tremove_list_variable = { name = edm_other target = building_type:${type} }\n`
  + (target ? `\t\tadd_to_variable_list = { name = ${target} target = building_type:${type} }\n` : '') + '\t}\n').join('');

const addUnits = (kind, units) => units.map(({ name, rules }) => {
  const place = [...(kind === 'navy' ? ['is_port = yes'] : []), ...rules];
  if (rules.some(r => r.includes('scope:edm_location'))) place.unshift('save_temporary_scope_as = edm_location');
  return `\tif = {\n\t\tlimit = {\n\t\t\tcan_build_unit_type = unit_type:${name}\n`
    + (place.length ? '\t\t\tany_owned_location = {\n' + place.map(r => `\t\t\t\t${r}\n`).join('') + '\t\t\t}\n' : '')
    + `\t\t}\n\t\tadd_to_variable_list = { name = edm_${kind} target = unit_type:${name} }\n\t}\n`;
}).join('');

const dropOldUnits = (kind, units) => units.filter(u => u.newer.length).map(({ name, newer }) =>
  `\tif = {\n\t\tlimit = {\n\t\t\tis_target_in_variable_list = { name = edm_${kind} target = unit_type:${name} }\n\t\t\tOR = {\n`
  + newer.map(n => `\t\t\t\tis_target_in_variable_list = { name = edm_${kind} target = unit_type:${n} }\n`).join('')
  + `\t\t\t}\n\t\t}\n\t\tremove_list_variable = { name = edm_${kind} target = unit_type:${name} }\n\t}\n`).join('');

const priceUnits = (kind, units) => units.map(({ name, category, demand }) =>
  `\tif = {\n\t\tlimit = { is_target_in_variable_list = { name = edm_${kind} target = unit_type:${name} } }\n`
  + `\t\tset_variable = {\n\t\t\tname = edm_factor\n\t\t\tvalue = {\n\t\t\t\tvalue = modifier:${category}_build_cost_modifier\n\t\t\t\tadd = 1\n`
  + `\t\t\t\tmultiply = var:edm_demand_${demand}\n\t\t\t}\n\t\t}\n`
  + `\t\tadd_to_variable_map = { name = edm_price_factor key = unit_type:${name} value = var:edm_factor }\n\t}\n`).join('');

const KINDS = ['army', 'navy'];

// How many suitable locations are compared for every building type (also in edm_market_effects.txt)
const SPOTS = Array.from({ length: 10 }, (_, i) => i + 1);

const buildSpots = () => {
  const save = (effect, map, scope) => `${effect} = {\n` + SPOTS.map((n, i) =>
    `\t${i ? 'else_if' : 'if'} = {\n\t\tlimit = { var:edm_spots = ${n} }\n\t\tadd_to_variable_map = { name = ${map}_${n} key = scope:edm_type value = scope:${scope} }\n\t}\n`).join('') + '}\n';
  return `
# Numbered maps for edm_market_effects.txt. Scope: country, var:edm_spots is the number to save to
edm_clear_spots = {
${SPOTS.map(n => `\tclear_variable_map = edm_spot_${n}\n\tclear_variable_map = edm_spot_building_${n}\n`).join('')}}

${save('edm_save_spot', 'edm_spot', 'edm_spot')}
${save('edm_save_spot_building', 'edm_spot_building', 'edm_spot_building')}`;
};

function buildScript({ byCat, estateOnly, used }, units, prices) {
  const from = (dlc, entries) => entries.filter(e => e.dlc === dlc);
  const names = entries => entries.map(e => e.name);
  const buildings = dlc => used.filter(c => from(dlc, byCat[c]).length).map(c => `\n\t# ${c}\n` + moveBuildings(names(from(dlc, byCat[c])), listName(c))).join('')
    + (from(dlc, estateOnly).length ? '\n\t# Only estates can build these\n' + moveBuildings(names(from(dlc, estateOnly)), null) : '');
  const perKind = (dlc, text, make) => KINDS.filter(k => from(dlc, units[k]).length).map(k => `\n\t# ${k}: ${text}\n` + make(k, from(dlc, units[k]))).join('');
  const add = dlc => perKind(dlc, 'units the country can recruit in at least one of its locations', addUnits);
  const drop = dlc => perKind(dlc, 'drop units that have a newer version in the list', dropOldUnits);
  const price = dlc => '\n\t# What to multiply the base price of a unit by\n' + KINDS.map(k => priceUnits(k, from(dlc, units[k]))).join('');
  const dlcs = CONTENT.map(c => c.dlc).filter(d => d && [...Object.values(byCat).flat(), ...estateOnly, ...units.army, ...units.navy].some(e => e.dlc === d));
  const eachDlc = step => dlcs.map(d => `\tif = {\n\t\tlimit = { has_dlc = "${d}" }\n\t\tedm_${step}_${d} = yes\n\t}\n`).join('');

  return `# Generated by tools/build.mjs from the game's files. Do not edit by hand.

# Scope: country
edm_clear_lists = {
	remove_variable = edm_ready
	remove_variable = edm_army_unit
	clear_variable_list = edm_army
	clear_variable_list = edm_navy
	clear_variable_map = edm_price_factor
	clear_variable_list = edm_other
${used.map(c => `\tclear_variable_list = ${listName(c)}\n`).join('')}}

# Scope: country. Everything buildable starts in edm_other, then known types move to their category.
# Buildings from other mods stay in edm_other, so they are never lost.
edm_fill_lists = {
	save_scope_as = edm_country
	every_buildable_building_type = {
		save_scope_as = edm_type
		scope:edm_country = {
			if = {
				limit = { NOT = { building_type_is_obsolete = scope:edm_type } }
				add_to_variable_list = { name = edm_other target = scope:edm_type }
			}
		}
	}
${buildings(null)}
	# Any army, see edm_unit_row in edm_drawer.gui. A foreign one does the job if the country has none.
	random_unit = {
		limit = { is_army = yes }
		save_scope_as = edm_any_army
	}
	if = {
		limit = { NOT = { exists = scope:edm_any_army } }
		random_country = {
			limit = { any_unit = { is_army = yes } }
			random_unit = {
				limit = { is_army = yes }
				save_scope_as = edm_any_army
			}
		}
	}
	if = {
		limit = { exists = scope:edm_any_army }
		set_variable = { name = edm_army_unit value = scope:edm_any_army }
	}
${add(null)}
	# Buildings and units from DLC, see the end of this file
${eachDlc('add')}${drop(null)}
	# Market impact on prices in the capital's market: every good, then every set of goods units are made of
${prices.goods.map(([good, normal]) => `\tset_variable = {
		name = edm_good_${good}
		value = {
			value = "goods:${good}.price_in_market(scope:edm_country.capital.market)"
			divide = ${normal}
			subtract = 1
			min = ${prices.min}
			max = ${prices.max}
		}
	}
`).join('')}${Object.entries(prices.demands).map(([demand, goods]) => `\tset_variable = {
		name = edm_demand_${demand}
		value = {
			value = 0
${goods.map(([good, amount]) => `\t\t\tadd = { value = var:edm_good_${good} multiply = ${amount} }\n`).join('')}			divide = ${Number(goods.reduce((sum, [, amount]) => sum + Number(amount), 0).toFixed(4))}
			add = 1
		}
	}
`).join('')}${price(null)}${eachDlc('price')}
	# Not needed any more, keep saves clean
	remove_variable = edm_factor
${[...prices.goods.map(([g]) => `good_${g}`), ...Object.keys(prices.demands).map(d => `demand_${d}`)].map(v => `\tremove_variable = edm_${v}\n`).join('')}
	set_variable = { name = edm_ready value = yes }
}

# Scope: country, see edm_market_effects.txt
edm_sort_buildings = {
${[...used.map(listName), 'edm_other'].map(l => `\tedm_sort_list = { list = ${l} }\n`).join('')}}
${dlcs.map(d => `
# ${d}: runs only with this DLC. Without it the game notes unknown names in error.log when it loads this file, which
# is harmless. Kept in effects of its own so that nothing else can be affected.
edm_add_${d} = {${buildings(d)}${add(d)}${drop(d)}}

edm_price_${d} = {${price(d)}}
`).join('')}${buildSpots()}`;
}

// When a location can get a higher rank, from the game's location ranks. They are listed from the best to the worst.
function buildRankTriggers() {
  const ranks = readDatabase('location_ranks', ['allow']);
  const wanted = ['town', 'city', 'megalopolis'];
  const triggers = wanted.map(name => {
    const i = ranks.findIndex(r => r.name === name);
    if (i < 0 || !ranks[i].allow) throw new Error(`Location rank not found or without conditions: ${name}`);
    const from = ranks[i].upgrade_from ?? ranks[i + 1]?.name;
    if (!from) throw new Error(`Location rank ${name}: nothing to upgrade from`);
    return `edm_can_become_${name} = {\n\tlocation_rank = location_rank:${from}\n\t${ranks[i].allow}\n}\n`;
  });
  return `# Generated by tools/build.mjs from the game's location ranks. Do not edit by hand. Scope: location\n\n${triggers.join('\n')}`;
}

// ---------- 3. Interface ----------
const indent = (s, n) => s.split('\n').map(l => (l ? '\t'.repeat(n) + l : l)).join('\n');

const categorySection = (list, title, icon, cell = 'edm_building_cell') => `vbox = {
	layoutpolicy_horizontal = expanding
	visible = "[Not(IsDataModelEmpty(GetPlayer.MakeScope.GetList('${list}')))]"
	using = bg_paper_card

	widget = {
		layoutpolicy_horizontal = expanding
		size = { -1 26 }
		using = bg_card_header_01

		hbox = {
			margin = { 6 0 }
			spacing = 4

			icon = {
				size = { 22 22 }
				texture = "gfx/interface/icons/${icon}.dds"
			}

			text_single = {
				text = "${title}"
				size = { 228 22 }
				autoresize = no
				align = left|nobaseline
				fontsize = 15
				fontsize_min = 11
				default_format = "#subtle_name"
			}

			expand = {}
		}
	}

	vbox = {
		layoutpolicy_horizontal = expanding
		margin = { 6 4 }

		fixedgridbox = {
			layoutpolicy_horizontal = expanding
			flipdirection = yes
			datamodel_wrap = 5
			addcolumn = 51
			addrow = 77
			datamodel = "[GetPlayer.MakeScope.GetList('${list}')]"

			item = {
				${cell} = {}
			}
		}
	}
}
`;

// Raw goods by the way they are gathered: list, title from the game, icon. In two columns too.
const GOODS_COLUMNS = [
  [['farming', 'wheat'], ['hunting', 'wild_game']],
  [['mining', 'iron'], ['gathering', 'clay'], ['forestry', 'lumber']],
].map(column => column.map(([method, icon]) => categorySection(`edm_goods_${method}`, `rgo_${method}`, `trade_goods/icon_goods_${icon}`, 'edm_goods_cell')));

function buildGui({ used }) {
  const columns = COLUMNS.map(column => column.filter(c => used.includes(c)).map(c => categorySection(listName(c), c, `building_categories/${c}`)));
  columns.at(-1).push(categorySection('edm_other', 'EDM_OTHER_BUILDINGS', 'building_categories/_default'));
  const column = sections => `vbox = {
	layoutpolicy_vertical = expanding
	minimumsize = { 267 -1 }
	maximumsize = { 267 -1 }
	ignoreinvisible = yes
	spacing = 4

${indent(sections.join('\n'), 1).trimEnd()}

	expand = {}
}
`;
  const list = (type, columns) => `type ${type} = hbox {
	layoutpolicy_horizontal = expanding
	spacing = 6

${indent(columns.map(column).join('\n'), 1).trimEnd()}

	expand = {}
}`;
  return `# Generated by tools/build.mjs. Do not edit by hand.

types edm_generated_types
{
${indent(list('edm_category_list', columns), 1)}

${indent(list('edm_goods_list', GOODS_COLUMNS), 1)}

${indent(buildMeasuredSpots(), 1).trimEnd()}
}
`;
}

// Ask the game for the income in every suitable location of one building type or good, see edm_measurer in
// edm_drawer.gui
function buildMeasuredSpots() {
  const answer = ({ gui, key, visible, contexts, scopes = '', income, profit }) => `widget = {
	visible = "[${visible}]"
${contexts.map(c => `	datacontext = "[${c}]"\n`).join('')}	visible_at_creation = no
	state = {
		name = _show
		duration = 0.1
		on_finish = "[GetScriptedGui('${gui}').Execute(GuiScope.SetRoot(GetPlayer.MakeScope).AddScope('edm_type', ${key}).AddScope('edm_spot', Location.MakeScope)${scopes}.AddScope('edm_income', MakeScopeValue(${income})).AddScope('edm_profit', MakeScopeValue(${profit})).End)]"
	}
}`;
  const map = (name, key) => `GetPlayer.MakeScope.GetVariableFromVariableMap('${name}', ${key})`;
  const buildings = SPOTS.flatMap(n => {
    const key = 'BuildingType.MakeScope', place = map(`edm_spot_${n}`, key), building = map(`edm_spot_building_${n}`, key);
    return [
      answer({ gui: 'edm_offer_place', key, visible: `And(${place}.IsSet, Not(${building}.IsSet))`, contexts: [`${place}.GetLocation`],
        income: 'GetBuildingTypeIncomeToOwnerInLocation(BuildingType.Self, Location.Self)', profit: 'GetBuildingTypeProfitInLocation(BuildingType.Self, Location.Self)' }),
      answer({ gui: 'edm_offer_building', key, visible: `${building}.IsSet`, contexts: [`${place}.GetLocation`, `${building}.GetBuilding`],
        scopes: ".AddScope('edm_spot_building', Building.MakeScope)", income: 'Building.GetIncomeToOwnerPerLevel', profit: 'Building.GetProfitPerLevel' }),
    ];
  });
  const goods = SPOTS.map(n => {
    const key = 'Goods.MakeScope', place = map(`edm_spot_${n}`, key);
    return answer({ gui: 'edm_offer_place', key, visible: `${place}.IsSet`, contexts: [`${place}.GetLocation`], income: 'Location.GetRGOIncomePerLevel', profit: 'Location.GetRGOProfitPerLevel' });
  });
  const type = (name, widgets) => `type ${name} = widget {\n${indent(widgets.join('\n'), 1)}\n}\n`;
  return `${type('edm_measured_spots', buildings)}\n${type('edm_measured_goods', goods)}`;
}

// Languages without a hand-made translation get a copy of the English texts, otherwise the game shows raw keys.
const COPY_MARK = '# Copy of the English texts. To translate: remove this line, then edit the texts.';
function buildLocalization() {
  const file = l => `main_menu/localization/${l}/edm_l_${l}.yml`;
  const english = read(path.join(ROOT, file('english')));
  const languages = fs.readdirSync(`${GAME}/main_menu/localization`).filter(l => fs.existsSync(`${GAME}/main_menu/localization/${l}/interfaces_l_${l}.yml`));
  for (const l of languages.filter(l => l !== 'english')) {
    const f = path.join(ROOT, file(l));
    if (!fs.existsSync(f) || read(f).includes(COPY_MARK)) write(file(l), english.replace('l_english:', `l_${l}:\n ${COPY_MARK}`));
  }
  return languages;
}

// ---------- 4. Checks ----------
function check(languages) {
  const errors = [];
  const files = modFiles(ROOT).map(f => path.join(ROOT, f));
  for (const f of files) {
    if (!/\.(gui|txt)$/.test(f)) continue;
    let d = 0;
    for (const ch of stripComments(read(f)).replace(/"[^"\n]*"/g, '')) {
      if (ch === '{') d++; else if (ch === '}' && --d < 0) break;
    }
    if (d) errors.push(`${path.relative(ROOT, f)}: unbalanced braces (${d})`);
  }

  const gui = files.filter(f => f.endsWith('.gui')).map(f => stripComments(read(f))).join('\n');
  let vanilla = '';
  for (const top of ['loading_screen', 'main_menu', 'in_game'])
    for (const f of fs.readdirSync(`${GAME}/${top}/gui`, { recursive: true }))
      if (f.endsWith('.gui')) vanilla += stripComments(read(`${GAME}/${top}/gui/${f}`)) + '\n';

  const names = re => new Set([...(vanilla + gui).matchAll(re)].map(m => m[1]));
  const templates = names(/\btemplate\s+(\w+)/gi);
  for (const [, t] of gui.matchAll(/\busing\s*=\s*(\w+)/g)) if (!templates.has(t)) errors.push(`unknown template: ${t}`);

  // Any widget-like word used here must be a declared type or be used as a block somewhere in vanilla.
  const types = names(/\btype\s+(\w+)\s*=/g);
  const usedBlocks = new Set([...vanilla.matchAll(/\b(\w+)\s*=\s*\{/g)].map(m => m[1]));
  for (const [, t] of gui.matchAll(/\b(\w+)\s*=\s*\{/g)) if (!types.has(t) && !usedBlocks.has(t)) errors.push(`unknown element: ${t}`);
  const props = new Set([...vanilla.matchAll(/\b(\w+)\s*=/g)].map(m => m[1]));
  for (const [, t] of gui.matchAll(/\b(\w+)\s*=/g)) if (!props.has(t) && !types.has(t)) errors.push(`unknown property: ${t}`);
  const blocks = names(/\bblock\s+"(\w+)"/g);
  for (const [, b] of gui.matchAll(/\bblockoverride\s+"(\w+)"/g)) if (!blocks.has(b)) errors.push(`unknown block: ${b}`);

  for (const [, t] of gui.matchAll(/"(gfx\/[^"]+\.dds)"/g))
    if (!['loading_screen', 'main_menu', 'in_game'].some(top => fs.existsSync(`${GAME}/${top}/${t}`))) errors.push(`missing texture: ${t}`);

  // GUI functions must exist as exact strings in the game executable. This catches typos, but a name can also be there
  // for another reason: only the running game proves that a function works (see README).
  const exe = fs.readFileSync(`${EU5}/binaries/eu5.exe`);
  const fns = new Set();
  // A string can mix text and several [expressions], each with an optional |format suffix.
  for (const [, str] of gui.matchAll(/"([^"\n]*)"/g)) for (const [, expr] of str.matchAll(/\[([^\]|]*)[^\]]*\]/g))
    for (const [w] of expr.replace(/'[^']*'/g, '').matchAll(/[A-Za-z_]\w*/g)) fns.add(w);
  const texts = files.filter(f => f.endsWith('.yml')).map(read).join('\n');
  for (const [, expr] of texts.matchAll(/\[([^\]|]*)[^\]]*\]/g)) for (const [w] of expr.replace(/'[^']*'/g, '').matchAll(/[A-Za-z_]\w*/g)) fns.add(w);
  for (const fn of fns) if (exe.indexOf(Buffer.from(`\0${fn}\0`, 'latin1')) < 0 && !new RegExp(`\\b${fn}\\b`).test(vanilla)) errors.push(`function not found in eu5.exe: ${fn}`);

  const actions = new Set([...read(`${GAME}/loading_screen/input_profile/default.profile`).matchAll(/name="(\w+)"/g)].map(m => m[1]));
  for (const [, a] of gui.matchAll(/\binput_action\s*=\s*"(\w+)"/g)) if (!actions.has(a)) errors.push(`unknown hotkey action: ${a}`);

  // Replacing a game file would clash with other mods, so the build must only add new files.
  for (const f of files) if (fs.existsSync(path.join(GAME, path.relative(ROOT, f)))) errors.push(`overwrites a game file: ${path.relative(ROOT, f)}`);

  // Every language needs every text, and every text used in the interface must exist in the mod or the game.
  const keys = f => [...read(f).matchAll(/^\s+(\w+):/gm)].map(m => m[1]);
  const locDir = l => path.join(ROOT, 'main_menu/localization', l);
  const english = keys(path.join(locDir('english'), 'edm_l_english.yml'));
  for (const l of languages) {
    const have = new Set(keys(path.join(locDir(l), `edm_l_${l}.yml`)));
    for (const k of english) if (!have.has(k)) errors.push(`${l}: missing text ${k}`);
    if (!read(path.join(locDir(l), `edm_l_${l}.yml`)).includes(`l_${l}:`)) errors.push(`${l}: missing the l_${l}: header`);
  }
  for (const [, k] of gui.matchAll(/"(EDM_\w+)"/g)) if (!english.includes(k)) errors.push(`text not defined: ${k}`);

  // Texts taken from the game must still be there.
  let gameTexts = '';
  for (const f of fs.readdirSync(`${GAME}/main_menu/localization/english`, { recursive: true })) if (f.endsWith('.yml')) gameTexts += read(`${GAME}/main_menu/localization/english/${f}`) + '\n';
  const known = new Set([...gameTexts.matchAll(/^\s*([\w.]+):/gm)].map(m => m[1]));
  for (const [, k] of gui.matchAll(/^\s*(?:text|title) = "(\w+)"/gm)) if (!known.has(k) && !english.includes(k)) errors.push(`text not found in the mod or the game: ${k}`);

  // The game reads these files only as UTF-8 with BOM.
  for (const f of files) if (/\.(gui|txt|yml)$/.test(f) && !fs.readFileSync(f, 'utf8').startsWith(BOM)) errors.push(`no UTF-8 BOM: ${path.relative(ROOT, f)}`);

  // Our own effects, triggers and scripted GUIs must exist under the names they are called by.
  const script = files.filter(f => /common.scripted_(effects|triggers|guis)/.test(f)).map(f => stripComments(read(f))).join('\n');
  const defined = new Set([...script.matchAll(/^(edm_\w+)\s*=\s*\{/gm)].map(m => m[1]));
  for (const [, n] of script.matchAll(/^\s+(edm_\w+)\s*=\s*(?:yes|no|\{)/gm)) if (!defined.has(n)) errors.push(`unknown script: ${n}`);
  for (const [, n] of script.matchAll(/\b(?:suitable|who|works) = (edm_\w+)/g)) if (!defined.has(n)) errors.push(`unknown script: ${n}`);
  for (const [, n] of gui.matchAll(/GetScriptedGui\(\s*'(\w+)'/g)) if (!defined.has(n)) errors.push(`unknown scripted GUI: ${n}`);

  // Every window listed for loading must exist.
  const widgets = read(path.join(ROOT, 'in_game/gui/scripted_widgets/edm_scripted_widgets.txt'));
  for (const [, file, w] of widgets.matchAll(/^(\S+)\s*=\s*(\w+)/gm))
    if (!fs.existsSync(path.join(ROOT, 'in_game', file)) || !gui.includes(`name = "${w}"`)) errors.push(`scripted widget not found: ${w}`);

  // Tabs: a button may only select a page that exists.
  const pages = new Set([...gui.matchAll(/HasValue\(\s*'edm_tab',\s*'(\w+)'/g)].map(m => m[1]));
  for (const [, t] of gui.matchAll(/Set\(\s*'edm_tab',\s*'(\w+)'/g)) if (!pages.has(t)) errors.push(`tab without a page: ${t}`);

  const views = new Set([...vanilla.matchAll(/OpenLateralView\w*\(\s*'(\w+)'/g)].map(m => m[1]));
  for (const [, v] of gui.matchAll(/OpenLateralView\w*\(\s*'(\w+)'/g)) if (!views.has(v)) errors.push(`unknown panel: ${v}`);
  return { errors: [...new Set(errors)], functions: fns.size };
}

// ---------- Run ----------
const buildings = readBuildings();
const units = readUnits();
const prices = readPrices(units);
write('in_game/common/scripted_effects/edm_generated_effects.txt', buildScript(buildings, units, prices));
write('in_game/common/scripted_triggers/edm_generated_triggers.txt', buildRankTriggers());
write('in_game/gui/edm_generated_categories.gui', buildGui(buildings));
const languages = buildLocalization();
console.log(`Buildings: ${buildings.total} (${buildings.estateOnly.length} estate-only, hidden). Units: ${units.army.length} land, ${units.navy.length} naval. From DLC: ${[...Object.values(buildings.byCat).flat(), ...buildings.estateOnly].filter(e => e.dlc).length} buildings, ${[...units.army, ...units.navy].filter(e => e.dlc).length} units. Languages: ${languages.length}.`);

const { errors, functions } = check(languages);
if (errors.length) { console.error('CHECK FAILED\n  ' + errors.join('\n  ')); process.exit(1); }
console.log(`Checks passed (${functions} GUI functions confirmed in eu5.exe).`);

if (process.argv.includes('--install')) {
  const dest = path.join(USER_DIR, 'mod', MOD_ID);
  if (fs.existsSync(dest)) {
    const meta = path.join(dest, '.metadata/metadata.json');
    if (!fs.existsSync(meta) || JSON.parse(read(meta)).id !== MOD_ID) throw new Error(`${dest} exists and is not this mod; not touching it`);
  }
  // Touch only what changed, so a game running with -debug_mode reloads just those files.
  const wanted = new Set(modFiles(ROOT));
  const changed = [...wanted].filter(f => !fs.existsSync(path.join(dest, f)) || !fs.readFileSync(path.join(ROOT, f)).equals(fs.readFileSync(path.join(dest, f))));
  for (const f of changed) { fs.mkdirSync(path.dirname(path.join(dest, f)), { recursive: true }); fs.copyFileSync(path.join(ROOT, f), path.join(dest, f)); }
  // Only files this builder makes are removed; anything else (e.g. thumbnail, workshop data) is left alone.
  const stale = modFiles(dest).filter(f => !wanted.has(f) && /edm_[a-z_]+\.(gui|txt|yml)$/.test(f));
  for (const f of stale) fs.unlinkSync(path.join(dest, f));
  console.log(`Installed: ${dest} (${changed.length} changed, ${stale.length} removed)`);
}
