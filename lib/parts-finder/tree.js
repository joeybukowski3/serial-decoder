// Symptom data for /appliance-parts-finder. Data only: no page access, no part numbers,
// no prices and no "fits your model" claims. Say "possible parts", never "the part you need".
//
// Each entry:
//   id         short id, also sent to Google Analytics as `reason`
//   appliance  id from APPLIANCES, or 'any' for a danger that applies to all of them
//   fuel       'electric' or 'gas' when the entry only applies to that type, otherwise null
//   label      what the homeowner sees
//   checks     safe things to look at first (on a stop entry: what is safe to do instead)
//   parts      possible parts, each with one line on why. Always empty on a stop entry.
//   safety     safety note for this symptom
//   stop       null, or the message shown instead of parts and retailer links
//   sources    published guides the row was checked against (not shown on the page)
//
// After changing anything here run `npm run build:parts-finder`, which rewrites the plain
// HTML copy in appliance-parts-finder.html. A test fails if the two do not match.

export const APPLIANCES = [
  { id: 'refrigerator', label: 'Refrigerator' },
  { id: 'washer', label: 'Washer' },
  { id: 'dryer', label: 'Dryer', needsFuel: true },
  { id: 'dishwasher', label: 'Dishwasher' },
  { id: 'range', label: 'Range or oven', needsFuel: true },
];

export const GENERAL_SAFETY =
  'Before you look any further, unplug the appliance or switch off its breaker, and turn off the water if it uses any. If you are unsure about anything, call a professional.';

const WATER_NEAR_POWER = 'Keep water away from the plug and outlet. If either is wet, switch off the breaker first and do not touch them.';
const GAS_PRO = 'Work on burners, ignition or the gas supply is a job for a licensed professional.';

export const SYMPTOMS = [
  // ── Refrigerator ──
  {
    id: 'fridge-warm-freezer-cold',
    appliance: 'refrigerator',
    fuel: null,
    label: 'Fridge is warm but the freezer is cold',
    checks: [
      'Food is not blocking the air vents inside.',
      'The temperature is set correctly.',
      'The door closes fully and seals all the way around.',
    ],
    parts: [
      { name: 'Evaporator fan motor', why: 'It blows cold air from the freezer into the fridge.' },
      { name: 'Defrost heater', why: 'If it fails, ice can build up and block the airflow.' },
      { name: 'Defrost thermostat or sensor', why: 'It helps control the defrost cycle that clears the ice.' },
      { name: 'Air damper', why: 'This small door lets cold air into the fridge and can stick shut.' },
    ],
    safety: 'Never chip ice away with a sharp tool, because it can puncture the cooling system.',
    stop: null,
    sources: [
      'https://www.ifixit.com/Wiki/Whirlpool_Refrigerator_Not_Cooling_But_Freezer_Works',
      'https://angi.com/articles/refrigerator-not-cooling-freezer-cold.htm',
      'https://www.appliancepartspros.com/repair-help/refrigerator-repair-help/refrigerator-freezer-is-cold-but-refrigerator-is-warm.html',
    ],
  },
  {
    id: 'fridge-freezer-warm',
    appliance: 'refrigerator',
    fuel: null,
    label: 'Fridge and freezer are both warm',
    checks: [
      'It has power: the light comes on and the breaker has not tripped.',
      'The temperature is set correctly.',
      'The condenser coils are free of dust, if you can reach them with the fridge unplugged.',
      'There is space around the fridge for air to move.',
    ],
    parts: [
      { name: 'Condenser fan motor', why: 'It cools the coils and compressor so the fridge can shed heat.' },
      { name: 'Evaporator fan motor', why: 'It moves cold air through both compartments.' },
      { name: 'Start relay', why: 'It helps the compressor start.' },
      { name: 'Temperature control or sensor', why: 'It tells the fridge when to cool.' },
      { name: 'Control board', why: 'It runs the fans and compressor. Rule out the other parts first.' },
    ],
    safety: 'If the fridge still does not cool, the sealed cooling system may be at fault. Only a certified technician should work on that.',
    stop: null,
    sources: [
      'https://www.ifixit.com/Wiki/Refrigerator_Not_Cooling',
      'https://fix.com/repair/appliance/refrigerator/fridge-and-freezer-are-too-warm',
      'https://www.repairclinic.com/RepairHelp/How-To-Fix-A-Freezer/96---/Freezer-not-freezing',
    ],
  },
  {
    id: 'fridge-ice-maker',
    appliance: 'refrigerator',
    fuel: null,
    label: 'Ice maker is not working',
    checks: [
      'The ice maker is switched on and its arm is down, if it has one.',
      'The water supply valve is open and the line is not kinked.',
      'The water filter is not overdue for a change.',
    ],
    parts: [
      { name: 'Water filter', why: 'A clogged filter slows the water going to the ice maker.' },
      { name: 'Water inlet valve', why: 'It lets water into the ice maker.' },
      { name: 'Ice maker assembly', why: 'The unit itself can wear out, even when it is getting water.' },
    ],
    safety: WATER_NEAR_POWER,
    stop: null,
    sources: [
      'https://www.ifixit.com/Wiki/Ice_Maker_Not_Making_Ice',
      'https://www.bobvila.com/articles/ice-maker-not-working/',
    ],
  },
  {
    id: 'fridge-leaking',
    appliance: 'refrigerator',
    fuel: null,
    label: 'Water is leaking',
    checks: [
      'The drain opening inside is not blocked by food or ice.',
      'The water line connections behind the fridge are dry.',
    ],
    parts: [
      { name: 'Water inlet valve', why: 'A worn or cracked valve can drip at the back.' },
      { name: 'Water line', why: 'The tubing can crack or come loose.' },
      { name: 'Drain pan', why: 'A cracked pan lets defrost water reach the floor.' },
    ],
    safety: WATER_NEAR_POWER,
    stop: null,
    sources: [
      'https://www.ifixit.com/Wiki/Refrigerator_Leaking_Water',
      'https://www.bobvila.com/articles/refrigerator-leaking-water/',
    ],
  },
  {
    id: 'fridge-noisy',
    appliance: 'refrigerator',
    fuel: null,
    label: 'It is noisy',
    checks: [
      'The fridge is level and does not rock.',
      'Nothing is touching the back or sides.',
    ],
    parts: [
      { name: 'Evaporator fan motor', why: 'A worn motor, or ice around the fan, makes noise inside the freezer.' },
      { name: 'Condenser fan motor', why: 'A worn motor or trapped dirt makes noise at the back, near the floor.' },
    ],
    safety: 'Loud clicking or buzzing from the compressor, along with poor cooling, needs a professional.',
    stop: null,
    sources: [
      'https://www.bobvila.com/articles/refrigerator-noise/',
      'https://www.ifixit.com/Wiki/Refrigerator_Makes_Humming_Noise',
    ],
  },
  {
    id: 'fridge-sealed-system',
    appliance: 'refrigerator',
    fuel: null,
    label: 'Refrigerant leak, oily residue or a failed compressor',
    checks: [
      'Unplug the fridge.',
      'Move food to a cooler or another fridge.',
    ],
    parts: [],
    safety: 'Do not puncture, cut or heat any tubing.',
    stop: 'Stop here and call a certified appliance technician. Refrigerant, the compressor and evaporator leaks are part of the sealed cooling system, which is not a do-it-yourself repair.',
    sources: [
      'https://www.epa.gov/section608/section-608-technician-certification-requirements',
      'https://searshomeservices.com/blog/5-situations-when-you-shouldnt-repair-appliances-yourself',
    ],
  },

  // ── Washer ──
  {
    id: 'washer-wont-drain',
    appliance: 'washer',
    fuel: null,
    label: 'It will not drain',
    checks: [
      'The drain hose is not kinked or crushed.',
      'The pump filter is clear, if your washer has one you can reach.',
    ],
    parts: [
      { name: 'Drain pump', why: 'It pushes the water out and can clog or fail.' },
      { name: 'Drain hose', why: 'It can be blocked or damaged.' },
      { name: 'Lid switch or door lock', why: 'Many washers will not drain unless they sense that the door is shut.' },
    ],
    safety: 'Water left in the tub may be hot. Let it cool before you go near it.',
    stop: null,
    sources: [
      'https://bobvila.com/articles/washer-not-draining',
      'https://www.asurion.com/connect/tech-tips/washing-machine-not-draining/',
    ],
  },
  {
    id: 'washer-wont-spin',
    appliance: 'washer',
    fuel: null,
    label: 'It will not spin',
    checks: [
      'The load is balanced and not too big.',
      'The lid or door is latched.',
    ],
    parts: [
      { name: 'Lid switch or door lock', why: 'The washer will not spin if it thinks the door is open.' },
      { name: 'Drive belt', why: 'On belt-driven washers, a worn or broken belt stops the drum.' },
      { name: 'Drive coupler', why: 'On some top loaders, it links the motor to the drum and can wear out.' },
      { name: 'Drain pump', why: 'Many washers will not spin until the water has drained.' },
    ],
    safety: 'Never reach into a drum that is still moving.',
    stop: null,
    sources: [
      'https://www.ifixit.com/Wiki/Washing_Machine_Not_Spinning',
      'https://www.searshomeservices.com/blog/what-to-do-when-your-washer-wont-spin-tips',
    ],
  },
  {
    id: 'washer-wont-fill',
    appliance: 'washer',
    fuel: null,
    label: 'It will not fill with water',
    checks: [
      'Both the hot and cold taps are fully open.',
      'The hoses are not kinked.',
      'The small screens where the hoses connect are clear. Turn off both taps before you look.',
    ],
    parts: [
      { name: 'Water inlet valve', why: 'It opens to let hot and cold water in.' },
      { name: 'Water level switch', why: 'If it fails, the washer may think it is already full.' },
      { name: 'Lid switch', why: 'Some top loaders will not fill if the lid switch has failed.' },
    ],
    safety: WATER_NEAR_POWER,
    stop: null,
    sources: [
      'https://www.ifixit.com/Wiki/Washing_Machine_Has_No_Water',
      'https://bobvila.com/articles/washing-machine-not-filling-with-water',
    ],
  },
  {
    id: 'washer-leaking',
    appliance: 'washer',
    fuel: null,
    label: 'It is leaking',
    checks: [
      'The hose connections are tight.',
      'You are using the right type and amount of detergent.',
      'The washer is not overloaded.',
    ],
    parts: [
      { name: 'Door seal', why: 'On front loaders, a torn or dirty seal leaks at the front.' },
      { name: 'Inlet hoses', why: 'Old hoses can crack or leak where they connect.' },
      { name: 'Drain pump', why: 'A cracked pump or worn seal leaks underneath.' },
      { name: 'Tub seal', why: 'A worn seal leaks from under the middle of the tub. This is usually a professional repair.' },
    ],
    safety: WATER_NEAR_POWER,
    stop: null,
    sources: [
      'https://www.ifixit.com/Wiki/Washing_Machine_Leaking',
      'https://www.whirlpool.com/blog/washers-and-dryers/leaking-washing-machine.html',
      'https://www.searshomeservices.com/blog/why-is-my-washing-machine-leaking-guide',
    ],
  },
  {
    id: 'washer-shaking',
    appliance: 'washer',
    fuel: null,
    label: 'It shakes hard',
    checks: [
      'All the feet touch the floor and the washer is level.',
      'The load is balanced.',
      'The shipping bolts were removed, if it is a newly installed front loader.',
    ],
    parts: [
      { name: 'Suspension rods or springs', why: 'They hold the tub steady and wear out with age.' },
      { name: 'Shock absorbers', why: 'On front loaders, they soak up movement during the spin.' },
    ],
    safety: 'Stop the cycle if the washer is moving across the floor. Get help to move it, because it is heavy.',
    stop: null,
    sources: [
      'https://www.ifixit.com/Wiki/Washing_Machine_Shaking',
      'https://fix.com/repair/appliance/washer/shaking-and-moving',
      'https://www.samsung.com/us/support/troubleshoot/TSG10007111',
    ],
  },

  // ── Dryer ──
  {
    id: 'dryer-no-heat',
    appliance: 'dryer',
    fuel: 'electric',
    label: 'It runs but there is no heat',
    checks: [
      'It is not set to an air-only or fluff cycle.',
      'The lint screen and vent are clear.',
      'Both halves of the dryer breaker are on. The drum can turn with only one half working.',
    ],
    parts: [
      { name: 'Heating element', why: 'It makes the heat and can burn out.' },
      { name: 'Thermal fuse', why: 'It cuts the heat for good if the dryer overheats, often because of a blocked vent.' },
      { name: 'Thermostat', why: 'It controls the temperature and can stop the heat if it fails.' },
    ],
    safety: 'Electric dryers use 240 volts. If the breaker trips again after you reset it, call an electrician.',
    stop: null,
    sources: [
      'https://www.ifixit.com/Wiki/Electric_Dryer_Not_Heating',
      'https://www.searshomeservices.com/blog/why-is-my-electric-dryer-not-getting-hot',
      'https://products.geappliances.com/appliance/gea-support-search-content?contentId=16921',
    ],
  },
  {
    id: 'dryer-slow',
    appliance: 'dryer',
    fuel: 'electric',
    label: 'It takes too long to dry',
    checks: [
      'The lint screen is clean.',
      'The vent is clear all the way to the outside.',
      'The dryer is not overloaded.',
    ],
    parts: [
      { name: 'Moisture sensor', why: 'A dirty or faulty sensor can misjudge how wet the clothes are.' },
      { name: 'Cycling thermostat', why: 'If it fails, the dryer may not get hot enough.' },
      { name: 'Heating element', why: 'A partly failed element gives weak heat.' },
    ],
    safety: 'A blocked vent is a fire risk. Do not use the dryer until the vent is clear.',
    stop: null,
    sources: [
      'https://products.geappliances.com/appliance/gea-support-search-content?contentId=18058',
      'https://www.appliancepartspros.com/repair-help/dryer-repair-help/dryer-takes-too-long.html',
      'https://searshomeservices.com/symptom/dryer-gets-hot-but-takes-long-time-to-dry',
      'https://www.partselect.com/Repair/Dryer/Not-Enough-Heat/',
    ],
  },
  {
    id: 'dryer-gas-heat',
    appliance: 'dryer',
    fuel: 'gas',
    label: 'It has no heat, weak heat or takes too long to dry',
    checks: [
      'Make sure it is not set to an air-only or fluff cycle.',
      'Clean the lint screen.',
      'Check that nothing is blocking the vent flap outside.',
    ],
    parts: [],
    safety: 'If you smell gas at any time, leave the building and call the gas company or 911 from outside.',
    stop: `Do not try to repair this yourself. If the checks below do not help, call a professional. ${GAS_PRO}`,
    sources: [
      'https://products.geappliances.com/appliance/gea-support-search-content?contentId=16922',
      'https://producthelp.whirlpool.com/Laundry/Stacked_Laundry_Center/Laundry_Tower/Dryer/Operation/Not_Heating/Not_Heating_-_Gas_Dryer',
      'https://searshomeservices.com/blog/5-situations-when-you-shouldnt-repair-appliances-yourself',
    ],
  },
  {
    id: 'dryer-wont-start',
    appliance: 'dryer',
    fuel: null,
    label: 'It will not start',
    checks: [
      'It has power and the breaker has not tripped.',
      'The door is latched.',
      'The control lock is off.',
    ],
    parts: [
      { name: 'Door switch', why: 'The dryer will not start if it thinks the door is open.' },
      { name: 'Thermal fuse', why: 'On many dryers, a blown fuse stops the motor.' },
      { name: 'Start switch', why: 'It can wear out and stop sending the start signal.' },
    ],
    safety: 'Do not use the dryer if the plug or cord is scorched, melted or hot. On a gas dryer, leave the gas line alone.',
    stop: null,
    sources: [
      'https://www.ifixit.com/Wiki/Dryer_Will_Not_Start',
      'https://www.bobvila.com/articles/dryer-wont-start/',
    ],
  },
  {
    id: 'dryer-drum',
    appliance: 'dryer',
    fuel: null,
    label: 'It runs but the drum will not turn',
    checks: ['The load is not jammed or too big.'],
    parts: [
      { name: 'Drive belt', why: 'It turns the drum and can snap or slip off.' },
      { name: 'Idler pulley', why: 'It keeps the belt tight.' },
      { name: 'Drum rollers', why: 'Worn or seized rollers can stop the drum.' },
    ],
    safety: 'Stop using the dryer until it is fixed, because clothes can overheat in a still drum. On a gas dryer, leave the gas line alone.',
    stop: null,
    sources: [
      'https://www.ifixit.com/Wiki/Dryer_Not_Spinning',
      'https://www.appliancepartspros.com/repair-help/dryer-repair-help/dryer-drum-not-turning.html',
    ],
  },
  {
    id: 'dryer-noisy',
    appliance: 'dryer',
    fuel: null,
    label: 'It squeaks or thumps',
    checks: ['Nothing is loose in the drum, such as coins, buttons or a shoe.'],
    parts: [
      { name: 'Drum rollers', why: 'Worn rollers squeak or thump as the drum turns.' },
      { name: 'Idler pulley', why: 'A worn pulley often squeals.' },
      { name: 'Drum glides', why: 'Worn glides let the drum rub or scrape.' },
      { name: 'Drive belt', why: 'A frayed belt can thump with each turn.' },
    ],
    safety: 'Stop using the dryer if you smell burning. On a gas dryer, leave the gas line alone.',
    stop: null,
    sources: [
      'https://www.ifixit.com/Wiki/Dryer_Squeaking',
      'https://asurion.com/connect/tech-tips/how-to-fix-noisy-dryer/',
    ],
  },

  // ── Dishwasher ──
  {
    id: 'dishwasher-wont-drain',
    appliance: 'dishwasher',
    fuel: null,
    label: 'It will not drain',
    checks: [
      'The filter is clean.',
      'The drain hose is not kinked.',
      'The knockout plug was removed, if a garbage disposal was just installed.',
    ],
    parts: [
      { name: 'Drain pump', why: 'It pushes the water out and can jam or fail.' },
      { name: 'Drain hose', why: 'It can be blocked or damaged.' },
      { name: 'Check valve', why: 'If it sticks shut, water cannot leave.' },
    ],
    safety: 'Watch for broken glass around the filter.',
    stop: null,
    sources: [
      'https://www.ifixit.com/Wiki/Dishwasher_Not_Draining',
      'https://www.thisoldhouse.com/plumbing/dishwasher-not-draining',
      'https://producthelp.whirlpool.com/Dishwashers/Product_Info/Dishwasher_Product_Assistance/Dishwasher_Not_Draining',
    ],
  },
  {
    id: 'dishwasher-not-cleaning',
    appliance: 'dishwasher',
    fuel: null,
    label: 'Dishes come out dirty',
    checks: [
      'The filter and spray arms are clean.',
      'Hot water reaches the kitchen tap.',
      'The spray arms spin freely and no dishes block them.',
    ],
    parts: [
      { name: 'Spray arm', why: 'A cracked or clogged arm cannot spray properly.' },
      { name: 'Water inlet valve', why: 'If it does not open fully, too little water gets in.' },
      { name: 'Circulation pump', why: 'It pushes water through the spray arms.' },
    ],
    safety: 'Let the inside cool first, because the heating element can be hot.',
    stop: null,
    sources: [
      'https://www.ifixit.com/Wiki/Dishwasher_Not_Cleaning',
      'https://fix.com/repair/appliance/dishwasher/not-cleaning-dishes-properly',
      'https://angi.com/articles/dishwasher-not-cleaning.htm',
    ],
  },
  {
    id: 'dishwasher-leaking',
    appliance: 'dishwasher',
    fuel: null,
    label: 'It is leaking',
    checks: [
      'The dishwasher is level.',
      'The door closes fully and nothing is in the way.',
      'You are using dishwasher detergent, not dish soap.',
    ],
    parts: [
      { name: 'Door gasket', why: 'A worn or dirty gasket lets water out around the door.' },
      { name: 'Spray arm', why: 'A cracked arm can spray water at the door.' },
      { name: 'Water inlet valve', why: 'A valve that sticks open can overfill the tub.' },
    ],
    safety: WATER_NEAR_POWER,
    stop: null,
    sources: [
      'https://www.ifixit.com/Wiki/Dishwasher_Leaking',
      'https://www.bobvila.com/articles/dishwasher-leaking/',
      'https://producthelp.whirlpool.com/Dishwashers/Product_Info/Dishwasher_Product_Assistance/Dishwasher_Leaking_Troubleshooting_Guide',
    ],
  },
  {
    id: 'dishwasher-wont-start',
    appliance: 'dishwasher',
    fuel: null,
    label: 'It will not start',
    checks: [
      'It has power and the breaker has not tripped.',
      'The door is latched.',
      'The control lock and delay start are off.',
    ],
    parts: [
      { name: 'Door latch', why: 'The dishwasher will not start unless it senses that the door is shut.' },
      { name: 'Thermal fuse', why: 'It cuts the power if the controls overheat.' },
      { name: 'Control panel', why: 'Worn buttons may not send the start signal.' },
    ],
    safety: 'Many dishwashers are wired in and have no plug, so switch off the breaker.',
    stop: null,
    sources: [
      'https://www.ifixit.com/Wiki/Dishwasher_Will_Not_Turn_On',
      'https://www.bobvila.com/articles/dishwasher-wont-turn-on/',
    ],
  },

  // ── Range or oven ──
  {
    id: 'range-burner',
    appliance: 'range',
    fuel: 'electric',
    label: 'A surface burner will not heat',
    checks: [
      'Both halves of the range breaker are on. The lights can work with only one half on.',
      'The coil is fully seated, if it is a coil burner. Let it cool first.',
    ],
    parts: [
      { name: 'Coil or radiant element', why: 'It makes the heat and can burn out.' },
      { name: 'Burner socket (coil burners)', why: 'The coil plugs into it, and the contacts can burn or loosen.' },
      { name: 'Infinite switch', why: 'It sits behind the knob and controls how much power the burner gets.' },
    ],
    safety: 'Electric ranges use 240 volts. Do not use a glass cooktop that is cracked.',
    stop: null,
    sources: [
      'https://www.ifixit.com/Wiki/Electric_Stove_Burner_Not_Working',
      'https://www.familyhandyman.com/appliance-repair/stove-repair/electric-stove-repair-tips',
      'https://fix.com/repair/appliance/range/element-will-not-heat',
    ],
  },
  {
    id: 'range-oven-no-heat',
    appliance: 'range',
    fuel: 'electric',
    label: 'The oven will not heat',
    checks: [
      'Both halves of the range breaker are on.',
      'It is not in demo mode, control lock or delay start.',
    ],
    parts: [
      { name: 'Bake element', why: 'This is the lower element, which does most of the heating.' },
      { name: 'Broil element', why: 'This is the upper element, used for broiling and sometimes for preheating.' },
      { name: 'Oven sensor', why: 'A faulty sensor gives the oven the wrong temperature.' },
      { name: 'Control board', why: 'It sends power to the elements. Rule out the other parts first.' },
    ],
    safety: 'Electric ovens use 240 volts. Let the oven cool fully before you look inside.',
    stop: null,
    sources: [
      'https://bobvila.com/articles/oven-not-heating',
      'https://www.searshomeservices.com/blog/10-reasons-your-electric-oven-is-not-heating-up',
      'https://producthelp.whirlpool.com/Cooking/Wall_Ovens_and_Ranges/Ranges/Oven_Concerns/Oven_Not_Working/Electric_Oven/Oven_Not_Heating_-_Powering_On_-_Electric_Range',
      'https://www.appliancepartspros.com/b/?p=11772',
    ],
  },
  {
    id: 'range-oven-temperature',
    appliance: 'range',
    fuel: 'electric',
    label: 'The oven temperature is off',
    checks: [
      'Compare the setting with an oven thermometer.',
      'Look up how to calibrate the oven in its manual.',
    ],
    parts: [
      { name: 'Oven sensor', why: 'It measures the temperature and can drift or fail.' },
      { name: 'Door gasket', why: 'A worn gasket lets heat escape.' },
    ],
    safety: 'Let the oven cool fully before you check the door gasket.',
    stop: null,
    sources: [
      'https://www.searshomeservices.com/blog/the-top-causes-of-oven-temperature-issues',
      'https://www.appliancepartspros.com/b/?p=11772',
    ],
  },
  {
    id: 'range-gas-heat',
    appliance: 'range',
    fuel: 'gas',
    label: 'A burner or the oven will not light, heat or hold its temperature',
    checks: [
      'Turn every burner and the oven off.',
      'Make sure the range is plugged in, because most need power to light.',
      'Once cool, check that each burner cap sits flat.',
    ],
    parts: [],
    safety: 'If you smell gas at any time, leave the building and call the gas company or 911 from outside.',
    stop: `Do not try to repair this yourself. If the checks below do not help, call a professional. ${GAS_PRO}`,
    sources: [
      'https://products.geappliances.com/appliance/gea-support-search-content?contentId=17361',
      'https://www.lg.com/us/support/help-library/lg-range-why-wont-my-burner-light--20153104499826',
      'https://searshomeservices.com/blog/5-situations-when-you-shouldnt-repair-appliances-yourself',
    ],
  },

  // ── Dangers that apply to any appliance ──
  {
    id: 'danger-gas-smell',
    appliance: 'any',
    fuel: null,
    label: 'You smell gas',
    checks: [
      'Leave the building now and take everyone with you.',
      'Do not touch light switches, plugs or appliances, and do not light anything.',
      'Call the gas company or 911 from outside.',
    ],
    parts: [],
    safety: 'Do not go back in until the gas company or fire department says it is safe.',
    stop: 'Leave now. Do not try to find or fix the leak yourself.',
    sources: [
      'https://www.mass.gov/info-details/what-to-do-if-you-smell-gas',
      'https://portal.ct.gov/PURA/Gas-Pipeline-Safety/What-To-Do-If--You-Smell-Natural-Gas',
    ],
  },
  {
    id: 'danger-electrical',
    appliance: 'any',
    fuel: null,
    label: 'You notice a burning smell, smoke, sparks, melted parts or a shock',
    checks: [
      'If there is a fire, leave and call 911.',
      'Stop using the appliance.',
      'Unplug it or switch off its breaker, but only if that is safe.',
    ],
    parts: [],
    safety: 'Do not touch the appliance if it is wet or has given anyone a shock.',
    stop: 'Stop using it and call a professional. Do not turn it back on to test it.',
    sources: [
      'https://doi.idaho.gov/psa/electrical-safety',
      'https://cob.org/services/safety/education-safety/electrical',
    ],
  },
  {
    id: 'microwave-internal',
    appliance: 'any',
    fuel: null,
    label: 'Your microwave needs an internal repair',
    checks: [
      'Unplug the microwave and stop using it.',
      'Leave the outer cover on.',
    ],
    parts: [],
    safety: 'A microwave can hold a deadly electrical charge even after it is unplugged.',
    stop: 'Stop here and call a professional, or replace the microwave. Do not open it.',
    sources: [
      'https://searshomeservices.com/blog/5-situations-when-you-shouldnt-repair-appliances-yourself',
      'https://www.worksafebc.com/resources/health-safety/incident-investigation-report-summaries/worker-electrocuted-while-working-on-microwave?lang=en',
    ],
  },
];
