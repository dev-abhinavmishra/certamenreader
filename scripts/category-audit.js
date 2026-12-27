// Category audit for the built-in Science Bowl question bank.
//
// Reads data/nsb-sample-packets.json.gz and flags questions whose stored
// category looks wrong. It uses category-defining words in the question stem
// and official answer, answer-line patterns, and the source subject label.
//
// Confidence:
//   high   - the question is clearly in another category, with a
//            category-defining word or answer pattern, and no defining word
//            for the stored category. `--fix` only changes these.
//   medium - likely wrong, or a mixed question where the other category wins.
//   low    - weak signal only.
//
// Usage:
//   node scripts/category-audit.js
//   node scripts/category-audit.js --json=/tmp/category-audit.json
//   node scripts/category-audit.js --fix
//
// npm run category:audit

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { splitMultipleChoice } from '../client/utilities/science-bowl-rules.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data/nsb-sample-packets.json.gz');
const args = Object.fromEntries(process.argv.slice(2)
  .filter(a => a.startsWith('--'))
  .map(a => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v === undefined ? true : v];
  }));
const JSON_OUT = typeof args.json === 'string' ? args.json : null;
const FIX = Boolean(args.fix);

export const CATEGORIES = [
  'Biology',
  'Chemistry',
  'Physics',
  'Mathematics',
  'Earth and Space Science',
  'Energy'
];
const ALLOWED = new Set(CATEGORIES);

const ELEMENT_NAMES = `hydrogen helium lithium beryllium boron carbon nitrogen oxygen fluorine neon
sodium magnesium aluminum aluminium silicon phosphorus sulfur chlorine argon potassium calcium scandium
titanium vanadium chromium manganese iron cobalt nickel copper zinc gallium germanium arsenic selenium
bromine krypton rubidium strontium yttrium zirconium niobium molybdenum technetium ruthenium rhodium
palladium silver cadmium indium tin antimony tellurium iodine xenon cesium caesium barium lanthanum cerium
praseodymium neodymium promethium samarium europium gadolinium terbium dysprosium holmium erbium thulium
ytterbium lutetium hafnium tantalum tungsten rhenium osmium iridium platinum gold mercury thallium lead
bismuth polonium astatine radon radium actinium thorium protactinium uranium neptunium plutonium americium
curium berkelium californium einsteinium fermium mendelevium nobelium lawrencium rutherfordium dubnium
seaborgium bohrium hassium meitnerium darmstadtium roentgenium copernicium nihonium flerovium moscovium
livermorium tennessine oganesson`.split(/\s+/);
const ELEMENT_SYMBOLS = new Set('H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og'.split(/\s+/));
const ELEMENT_SET = new Set(ELEMENT_NAMES);

// A question can contain words from more than one area. Strong words are
// defining terms for one area; medium words are useful clues; weak words are
// too common to decide a category alone. Phrases are matched after hyphens and
// HTML tags become spaces.
const STRONG = {
  Biology: [
    'cell', 'cells', 'cellular', 'organelle', 'organelles', 'mitochondria', 'mitochondrion',
    'ribosome', 'ribosomes', 'chromosome', 'chromosomes', 'dna', 'rna', 'gene', 'genes', 'genetic',
    'genetics', 'genome', 'allele', 'alleles', 'protein', 'proteins', 'enzyme', 'enzymes',
    'amino acid', 'amino acids', 'photosynthesis', 'respiration', 'mitosis', 'meiosis', 'atp',
    'bacteria', 'bacterium', 'virus', 'viruses', 'fungi', 'fungus', 'organism', 'organisms',
    'species', 'tissue', 'tissues', 'organ', 'organs', 'neuron', 'neurons', 'muscle', 'muscles',
    'bone', 'bones', 'skeleton', 'hormone', 'hormones', 'insulin', 'antibody', 'antibodies',
    'antigen', 'pathogen', 'vaccine', 'antibiotic', 'evolution', 'natural selection', 'ecosystem',
    'ecology', 'habitat', 'chloroplast', 'chlorophyll', 'fermentation', 'glycolysis', 'antibiotic',
    'prokaryote', 'eukaryote', 'prokaryotic', 'eukaryotic', 'osmosis', 'homeostasis', 'mutation',
    'mutations', 'phenotype', 'genotype', 'dominant', 'recessive', 'punnett', 'pedigree',
    'symbiosis', 'parasite', 'predator', 'prey', 'taxonomy', 'genus', 'phylum', 'mammal', 'mammals',
    'bird', 'birds', 'fish', 'insects', 'insect', 'amphibian', 'reptile', 'reptiles', 'invertebrate',
    'vertebrate', 'plant', 'plants', 'animal', 'animals', 'blood', 'heart', 'brain', 'lung', 'lungs',
    'liver', 'kidney', 'kidneys', 'stomach', 'intestine', 'retina', 'concussion', 'reflex', 'nerve',
    'nervous', 'circulatory', 'digestive', 'respiratory', 'skeletal', 'immune', 'pathogen',
    'cellulose', 'hemoglobin', 'chloroplast', 'xylem', 'phloem', 'pollen', 'seed', 'seeds',
    'moss', 'fern', 'yeast', 'mold', 'protist', 'biodiversity', 'biome', 'savanna', 'tundra',
    'microbiology', 'botany', 'zoology', 'anatomy', 'physiology', 'biochemistry', 'molecular biology',
    'adaptation', 'gland', 'glands', 'feather', 'feathers', 'chromatid', 'chromatids', 'dinoflagellate',
    'dinoflagellates', 'oyster', 'oysters', 'toxin', 'toxins', 'venom', 'metamorphosis', 'larva',
    'larvae', 'pupa', 'spore', 'spores', 'gamete', 'gametes', 'ovary', 'testis', 'embryo', 'embryos',
    'krebs', 'krebs cycle', 'tca cycle', 'citric acid cycle', 'cellular respiration', 'atp', 'nadh',
    'photosynthesis', 'endocrinology'
  ],
  Chemistry: [
    'atom', 'atoms', 'atomic number', 'molecule', 'molecules', 'molecular', 'element', 'elements',
    'compound', 'compounds', 'ion', 'ions', 'ionic', 'covalent', 'covalent bond', 'ionic bond',
    'chemical bond', 'chemical formula', 'chemical reaction', 'periodic table', 'periodic',
    'reactant', 'reactants', 'acid', 'acids', 'ph',
    'molar', 'molarity', 'mole', 'moles', 'avogadro', 'stoichiometry', 'solute', 'solvent',
    'solubility', 'concentration', 'titration', 'oxidation', 'reduction', 'redox', 'catalyst',
    'equilibrium', 'enthalpy', 'entropy', 'thermochemistry', 'organic chemistry', 'hydrocarbon',
    'alkane', 'alkene', 'alkyne', 'alcohol', 'carboxylic acid', 'ester', 'polymer', 'isomer',
    'functional group', 'benzene', 'chemistry', 'chemical', 'distillation', 'filtration',
    'chromatography', 'precipitate', 'electrolysis', 'galvanic', 'electrode', 'anode', 'cathode',
    'valence', 'orbital', 'orbitals', 'quantum number', 'pauli', 'hund', 'aufbau',
    'le chatelier', 'gibbs free energy', 'hess', 'calorimetry', 'colligative', 'buffer', 'buffers',
    'amphoteric', 'alloy', 'metallic bond', 'intermolecular', 'hydrogen bond', 'dipole', 'polarity',
    'lewis structure', 'vsepr', 'hybridization', 'carbonate', 'sulfate', 'nitrate', 'oxide',
    'hydroxide', 'hydrochloric', 'sulfuric', 'ammonia', 'methane', 'hydrogen peroxide',
    'sodium chloride', 'ethanol', 'polystyrene', 'polyethylene', 'peptide bond', 'esterification',
    'saponification', 'crystallization', 'allotrope', 'allotropes', 'isotope', 'isotopes',
    'radioactive decay', 'nuclear reaction', 'polymer', 'polymers', 'polymerization', 'plastic',
    'plastics', 'organic', 'synthetic', 'monomer', 'monomers', 'noble gas', 'noble gases',
    'outer shell', 'valence electron', 'valence electrons', 'atomic number', 'atomic mass',
    'atomic structure', 'electron configuration', 'periodic table'
  ],
  Physics: [
    'force', 'forces', 'motion', 'velocity', 'acceleration', 'momentum', 'inertia', 'newton',
    'newtons', 'gravity', 'gravitational', 'friction', 'kinetic energy', 'potential energy',
    'torque', 'angular momentum', 'projectile', 'trajectory', 'wave', 'waves', 'wavelength',
    'amplitude', 'refraction', 'reflection', 'lens', 'lenses', 'mirror', 'optics', 'electromagnetic',
    'photon', 'photons', 'quantum', 'electric field', 'electric charge', 'electric current',
    'current', 'voltage', 'resistance', 'ohm', 'ohms', 'circuit', 'circuits', 'capacitor',
    'inductor', 'magnetic field', 'magnetic', 'electromagnet', 'faraday', 'maxwell', 'buoyancy',
    'fluid', 'viscosity', 'bernoulli', 'conduction', 'convection', 'radiation', 'specific heat',
    'ideal gas', 'plasma', 'nuclear fission',
    'nuclear fusion', 'radioactive', 'radioactivity', 'fission', 'fusion', 'half-life',
    'alpha particle', 'beta particle', 'gamma ray', 'relativity', 'einstein', 'photoelectric',
    'interference', 'diffraction', 'doppler', 'polarization', 'physics', 'pendulum', 'harmonic',
    'convex', 'concave', 'superconductor', 'semiconductor', 'transistor', 'diode', 'laser',
    'microwave', 'x-ray', 'ultraviolet', 'infrared', 'quark', 'quarks', 'lepton', 'leptons',
    'boson', 'fermion', 'neutrino', 'neutrinos', 'hadron', 'subatomic', 'particle physics', 'standard model',
    'si unit', 'si base unit', 'base unit', 'base units', 'weight', 'generator', 'incandescent',
    'satellite', 'satellites', 'orbit', 'orbits', 'orbital',
    'visible light', 'speed of light', 'light wave', 'light ray', 'light rays', 'sound', 'electricity',
    'thermodynamics', 'mechanics', 'electromagnetism', 'optics', 'special relativity',
    'general relativity', 'kinematics', 'dynamics', 'centripetal', 'oscillation', 'frequency',
    'hertz', 'joule', 'joules', 'watt', 'watts', 'volt', 'volts', 'ampere', 'amperes', 'coulomb',
    'tesla', 'farad', 'siemens', 'weber', 'henry'
  ],
  Mathematics: [
    'integer', 'integers', 'rational', 'irrational', 'real number', 'complex number', 'imaginary',
    'prime', 'primes', 'composite', 'divisor',
    'divisors', 'remainder', 'modulo', 'modular', 'gcd', 'lcm', 'median', 'standard deviation',
    'variance', 'probability', 'permutation', 'combinations', 'combination', 'factorial', 'binomial',
    'sequence', 'arithmetic sequence', 'geometric sequence', 'fibonacci', 'algebra', 'algebraic',
    'polynomial', 'quadratic', 'intercept', 'linear equation',
    'exponential', 'logarithm', 'logarithmic', 'matrix', 'matrices', 'determinant', 'geometry',
    'triangle', 'triangles', 'rectangle', 'polygon', 'polygons', 'perimeter',
    'circumference', 'hypotenuse', 'pythagorean', 'congruent', 'trigonometry', 'trigonometric',
    'sine', 'cosine', 'tangent', 'radian', 'radians', 'midpoint', 'parabola', 'ellipse', 'hyperbola',
    'calculus', 'derivative', 'derivatives', 'integral', 'integrals', 'differentiate', 'integrate',
    'taylor series', 'maclaurin', 'addition', 'subtraction', 'multiplication', 'division',
    'quotient', 'computation', 'solve for',
    'graph', 'graphs', 'variable', 'variables', 'data', 'table',
    'chart', 'plot', 'scatter plot', 'bar graph', 'line graph', 'pie chart',
    'subset', 'venn diagram', 'number theory',
    'diophantine', 'pigeonhole', 'mathematical induction', 'theorem', 'conjecture', 'digit',
    'digits', 'zeroes', 'zeros', 'place value', 'scientific notation', 'standard form',
    'square root', 'cube root', 'square', 'squared', 'cubed', 'exponent', 'exponents',
    'quadrilateral', 'parallelogram', 'trapezoid', 'rhombus', 'arc length',
    'sector', 'coordinate', 'coordinates', 'function',
    'functions', 'domain', 'range', 'inequality', 'absolute value', 'factorization', 'prime factorization',
    'long division', 'mixed number', 'improper fraction', 'equivalent fraction', 'lowest terms'
  ],
  'Earth and Space Science': [
    'planet', 'planets', 'planetary', 'solar system', 'sun', 'moon', 'star', 'stars', 'galaxy',
    'galaxies', 'universe', 'cosmos', 'cosmology', 'asteroid', 'asteroids', 'comet', 'comets',
    'meteor', 'meteorite', 'meteoroid', 'orbit', 'orbits', 'eclipse', 'solar eclipse', 'lunar eclipse',
    'tide', 'tides', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto',
    'satellite', 'nebula', 'supernova', 'black hole', 'neutron star', 'white dwarf', 'red giant',
    'main sequence', 'big bang', 'light year', 'parsec', 'astronomical unit', 'constellation',
    'hubble', 'kepler', 'copernicus', 'galileo', 'telescope', 'redshift', 'parallax', 'astronomy',
    'astrophysics', 'astronomer', 'astronomical', 'rock', 'rocks', 'mineral', 'minerals', 'igneous',
    'sedimentary', 'metamorphic', 'magma', 'lava', 'volcano', 'volcanoes', 'volcanic', 'earthquake',
    'earthquakes', 'seismic', 'seismograph', 'plate tectonics', 'tectonic', 'tectonic plate',
    'continental drift', 'pangaea', 'subduction', 'erosion', 'weathering', 'deposition', 'sediment',
    'soil', 'strata', 'fossil', 'fossils', 'geology', 'geologic', 'crust', 'mantle', 'outer core',
    'inner core', 'lithosphere', 'asthenosphere', 'mountain', 'mountains', 'valley', 'canyon',
    'delta', 'river', 'rivers', 'lake', 'ocean', 'oceans', 'sea', 'seas', 'water cycle',
    'transpiration', 'weather', 'climate', 'troposphere', 'stratosphere', 'mesosphere',
    'thermosphere', 'ozone', 'greenhouse',
    'front', 'hurricane', 'tornado', 'typhoon', 'cyclone', 'storm', 'thunderstorm', 'lightning',
    'barometric', 'humidity', 'dew point', 'el nino', 'la nina', 'jet stream', 'coriolis',
    'solstice', 'equinox', 'latitude', 'longitude', 'topographic', 'contour', 'tsunami', 'geyser',
    'glacier', 'glaciers', 'ice age', 'permafrost', 'desert', 'rainforest', 'tundra', 'savanna',
    'oceanography', 'salinity', 'gulf stream', 'thermohaline', 'upwelling', 'abyssal', 'trench',
    'mid-ocean ridge', 'seafloor', 'meteorology', 'geoscience', 'earth science', 'earth and space',
    'earth', 'atmospheric', 'cloud', 'clouds', 'altostratus', 'cumulus', 'stratus', 'cirrus', 'latitudes',
    'tributary', 'watershed', 'barometer', 'anemometer', 'psychrometer', 'seismology', 'geologist',
    'astronaut', 'spacecraft', 'space station', 'milky way', 'kuiper belt', 'oort cloud',
    'dwarf planet', 'exoplanet', 'light-year', 'sunspot', 'solar flare', 'aurora', 'geomagnetic',
    'stellar', 'interstellar', 'galactic', 'cosmic', 'equator', 'equatorial', 'lunar', 'solar',
    'planetary', 'observatory', 'space', 'red dwarf', 'brown dwarf', 'quasar', 'pulsar',
    'galaxy cluster', 'solar nebula', 'ice giant', 'gas giant', 'terrestrial planet'
  ],
  Energy: [
    'renewable energy', 'nonrenewable energy', 'non-renewable energy', 'fossil fuel', 'fossil fuels',
    'coal', 'petroleum', 'natural gas', 'gasoline', 'diesel', 'refinery', 'combustion',
    'greenhouse gas', 'carbon footprint', 'energy efficiency', 'energy conservation', 'insulation',
    'solar cell', 'solar panel', 'solar power', 'solar thermal', 'photovoltaic', 'photovoltaics',
    'wind turbine', 'wind power', 'wind energy', 'hydroelectric', 'hydro power', 'tidal power',
    'wave power', 'geothermal', 'biomass', 'biofuel', 'biofuels', 'ethanol', 'biodiesel',
    'nuclear power', 'nuclear reactor', 'nuclear energy', 'fuel cell', 'fuel cells',
    'rechargeable', 'generator', 'generators', 'turbine', 'turbines', 'power plant', 'power plants',
    'electric grid', 'smart grid', 'transmission line', 'transformer', 'kilowatt', 'kilowatt-hour',
    'kilowatt hour', 'megawatt', 'gigawatt', 'btu', 'heat engine', 'carnot cycle', 'energy storage',
    'flywheel', 'supercapacitor', 'energy policy', 'department of energy', 'energy source',
    'energy sources', 'energy transformation', 'energy conversion', 'energy transfer',
    'energy production', 'energy consumption', 'energy use', 'energy demand', 'energy supply',
    'energy crisis', 'energy carrier', 'lead-acid battery', 'lead acid battery', 'battery',
    'batteries', 'lithium battery', 'lithium ion', 'electricity generation', 'generate electricity',
    'electrical grid', 'power grid', 'solar energy', 'wind farm', 'oil spill', 'drilling',
    'fracking', 'tar sands', 'cogeneration', 'district heating', 'energy efficiency',
    'light bulb', 'led bulb', 'incandescent', 'fluorescent'
  ]
};

const MEDIUM = {
  Biology: ['plant', 'plants', 'animal', 'animals', 'growth', 'reproduce', 'reproduction', 'digest',
    'digestion', 'breathing', 'circulation', 'brain', 'heart', 'blood', 'skin', 'eye', 'ear',
    'leaf', 'leaves', 'root', 'roots', 'stem', 'fruit', 'flower', 'flowers', 'tree', 'trees',
    'fish', 'frog', 'bird', 'mammal', 'reptile', 'insect', 'bacteria', 'virus', 'food chain',
    'food web', 'producer', 'consumer', 'decomposer', 'adaptation', 'extinction', 'fossil record'],
  Chemistry: ['water', 'oxygen', 'hydrogen', 'carbon', 'nitrogen', 'iron', 'metal', 'metals',
    'base', 'bases', 'product', 'products', 'carbon dioxide', 'carbon monoxide', 'glucose',
    'sucrose', 'cellulose', 'amino', 'salt', 'salts', 'solution', 'solutions', 'mixture', 'mixtures', 'gas', 'liquid', 'solid',
    'melting', 'boiling', 'freezing', 'rust', 'rusting', 'burning', 'fuel', 'fuels', 'plastic',
    'plastics', 'medicine', 'paint', 'soap', 'bleach', 'fluoride', 'toothpaste', 'acidic',
    'alkaline', 'toxic', 'poison', 'mineral acid', 'ore', 'steel', 'bronze', 'brass'],
  Physics: ['matter', 'mass', 'energy', 'power', 'work', 'force', 'motion', 'speed', 'volume', 'density',
    'accelerating', 'phase change', 'melting', 'boiling', 'freezing', 'sublimation', 'evaporation', 'condensation',
    'boils', 'melts', 'freezes', 'proton', 'neutrons', 'neutron', 'electron',
    'temperature', 'heat', 'thermal', 'pressure', 'density', 'sound', 'light', 'electricity', 'proton',
    'protons', 'neutron', 'neutrons', 'electron', 'electrons',
    'distance', 'time', 'unit', 'units', 'measure', 'measurement', 'instrument', 'machine',
    'machines', 'lever', 'pulley', 'gear', 'gears', 'spring', 'friction', 'collision', 'elastic',
    'inelastic', 'trajectory', 'flight', 'air resistance', 'vacuum', 'vacuum tube', 'mirror',
    'lens', 'camera', 'telescope', 'microscope', 'radio', 'radar', 'sonar', 'television',
    'telephone', 'computer', 'electronics', 'electric', 'electrical', 'magnet', 'magnets',
    'north pole', 'south pole', 'ac', 'dc', 'direct current', 'alternating current', 'phase',
    'ampere', 'voltage', 'current', 'power', 'watt', 'joule', 'newton', 'meter', 'kilogram',
    'second', 'kelvin', 'mole', 'candela', 'si base unit', 'metric', 'weightless', 'orbit'],
  Mathematics: ['number', 'numbers', 'count', 'counting', 'sum', 'difference', 'product', 'average',
    'angle', 'angles', 'degree', 'degrees', 'radius', 'diameter', 'arc', 'calculate', 'compute',
    'evaluate', 'simplify', 'solve', 'fraction', 'fractions', 'decimal', 'percent', 'percentage',
    'ratio', 'proportion', 'integer', 'integers', 'factor', 'factors', 'multiple', 'multiples',
    'equation', 'equations', 'function', 'functions', 'slope', 'coordinate', 'coordinates', 'axis',
    'x axis', 'y axis', 'rounded', 'rounding', 'nearest tenth', 'nearest hundredth',
    'nearest thousandth', 'nearest whole number', 'nearest integer', 'significant figures',
    'scientific notation', 'standard form', 'square root', 'cube root', 'square', 'squared', 'cubed',
    'exponent', 'exponents', 'digit', 'digits', 'geometric', 'domain', 'range', 'place value',
    'multiply', 'divide', 'subtract', 'add', 'plus', 'minus', 'times', 'equals', 'total',
    'how many', 'what is the value', 'give your answer', 'round', 'rounded', 'nearest',
    'convert', 'conversion', 'measurement', 'units', 'length', 'width', 'height', 'distance',
    'speed', 'perimeter', 'area', 'volume', 'circle', 'circles', 'square', 'squares', 'cube',
    'cubes', 'sphere', 'cylinder', 'cone', 'line', 'lines', 'point', 'points', 'plane',
    'graph', 'graphs', 'chart', 'table', 'data', 'mean', 'median', 'mode', 'chance', 'odds',
    'time', 'clock', 'calendar', 'money', 'interest', 'profit', 'loss', 'pattern', 'patterns',
    'series', 'order', 'ordered', 'smallest', 'largest', 'greatest', 'least', 'half', 'third',
    'quarter', 'twice', 'double', 'triple', 'squared', 'cubed', 'power', 'root', 'radical'],
  'Earth and Space Science': ['earth', 'sun', 'moon', 'sky', 'season', 'seasons', 'day', 'night',
    'year', 'planet', 'planets', 'star', 'stars', 'space', 'solar', 'lunar', 'rock', 'rocks',
    'stone', 'stones', 'sand', 'dirt', 'mud', 'ground', 'land', 'water', 'waterfall', 'stream',
    'ocean', 'lake', 'river', 'wind', 'rain', 'snow', 'hail', 'ice', 'frost', 'fog', 'mist',
    'temperature', 'air', 'air mass', 'pressure', 'altitude', 'elevation', 'mountain', 'hill',
    'volcano', 'earthquake', 'flood', 'drought', 'erosion', 'soil', 'map', 'maps', 'compass',
    'north', 'south', 'east', 'west', 'pole', 'poles', 'equator', 'hemisphere', 'geographic'],
  Energy: ['energy', 'energies', 'fuel', 'fuels', 'electricity', 'electric', 'power', 'heat',
    'light', 'sun', 'wind', 'water', 'nuclear', 'radiation', 'solar', 'battery', 'engine',
    'motor', 'generator', 'turbine', 'efficiency', 'conservation', 'pollution', 'emissions',
    'environment', 'climate change', 'global warming', 'renewable', 'nonrenewable', 'resource',
    'resources', 'waste', 'recycling', 'cooking', 'appliance', 'appliances', 'lighting']
};

const WEAK = {
  Biology: ['life', 'living', 'human', 'humans', 'body', 'healthy', 'health', 'food', 'eat', 'eating'],
  Chemistry: ['matter', 'material', 'materials', 'substance', 'substances', 'change', 'changes',
    'mix', 'react', 'reaction', 'reactions', 'gas', 'solid', 'liquid', 'particle', 'particles'],
  Physics: ['move', 'moves', 'moving', 'push', 'pull', 'fall', 'falling', 'throw', 'roll', 'spin',
    'sound', 'color', 'color of', 'bright', 'dark', 'hot', 'cold', 'heavy', 'light', 'speed'],
  Mathematics: ['true', 'false', 'choose', 'which', 'following', 'best', 'describe', 'name',
    'value', 'number', 'numbers', 'equal', 'equation', 'figure', 'shown'],
  'Earth and Space Science': ['world', 'nature', 'natural', 'outdoors', 'weather', 'climate',
    'environment', 'surface', 'layer', 'layers', 'deep', 'high', 'low'],
  Energy: ['power', 'work', 'useful', 'cost', 'costs', 'save', 'saving', 'saves', 'use', 'uses',
    'used', 'produce', 'produces', 'producing', 'generate', 'generates', 'generating']
};

const ANSWER_STRONG = {
  Biology: ['mitochondria', 'mitochondrion', 'ribosome', 'ribosomes', 'nucleus', 'chloroplast',
    'chromosome', 'chromosomes', 'dna', 'rna', 'atp', 'protein', 'proteins', 'enzyme', 'enzymes',
    'protein synthesis', 'photosynthesis', 'cellular respiration', 'mitosis', 'meiosis', 'cell membrane',
    'cell wall', 'cytoplasm', 'organelle', 'organelles', 'hemoglobin', 'insulin', 'antibody',
    'antibodies', 'vaccine', 'antibiotic', 'bacteria', 'bacterium', 'virus', 'viruses', 'fungus',
    'fungi', 'protist', 'protists', 'mammal', 'mammals', 'reptile', 'reptiles', 'amphibian',
    'amphibians', 'insect', 'insects', 'vertebrate', 'invertebrates', 'protein', 'cellulose',
    'glucose', 'starch', 'glycogen', 'lipid', 'lipids', 'carbohydrate', 'carbohydrates',
    'amino acid', 'amino acids', 'nucleotide', 'nucleotides', 'gene', 'genes', 'allele',
    'alleles', 'phenotype', 'genotype', 'dominant', 'recessive', 'homozygous', 'heterozygous',
    'evolution', 'natural selection', 'taxonomy', 'species', 'genus', 'phylum', 'organ',
    'tissue', 'concussion', 'retina', 'hormone', 'hormones', 'neuron', 'neurons', 'reflex',
    'xylem', 'phloem', 'chlorophyll', 'pollen', 'ovule', 'embryo', 'fermentation',
    'homeostasis', 'osmosis', 'diffusion', 'active transport', 'symbiosis', 'parasitism',
    'mutualism', 'commensalism', 'predation', 'food chain', 'food web', 'biome', 'ecosystem']
};

ANSWER_STRONG['Earth and Space Science'] = ['latitude', 'longitude', 'tributary', 'watershed', 'humidity', 'relative humidity', 'barometer', 'anemometer', 'psychrometer', 'seismograph', 'topographic map', 'contour line', 'weather front', 'cold front', 'warm front', 'el nino', 'la nina', 'jet stream', 'gulf stream', 'tsunami', 'geyser', 'aquifer', 'water table', 'ozone layer', 'greenhouse effect', 'milky way', 'solar system', 'kuiper belt', 'oort cloud', 'asteroid belt', 'light year', 'parsec', 'astronomical unit', 'igneous rock', 'sedimentary rock', 'metamorphic rock', 'granite', 'basalt', 'limestone', 'sandstone', 'shale', 'slate', 'marble', 'quartz', 'feldspar', 'mica', 'calcite', 'gypsum', 'rock cycle', 'water cycle', 'red tide', 'tide', 'tides', 'lunar cycle', 'solar eclipse', 'lunar eclipse', 'planet', 'moon', 'sun', 'earth', 'mars', 'venus', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto'];

const ANSWER_MEDIUM = {
  Chemistry: ['element', 'compound', 'molecule', 'atom', 'ion', 'acid', 'base', 'salt', 'oxide',
    'hydroxide', 'carbonate', 'sulfate', 'nitrate', 'chloride', 'phosphate', 'formula',
    'mixture', 'solution', 'precipitate', 'catalyst', 'isotope', 'allotrope', 'polymer', 'metal'],
  Physics: ['force', 'energy', 'motion', 'velocity', 'acceleration', 'momentum', 'wave', 'waves',
    'frequency', 'wavelength', 'amplitude', 'current', 'voltage', 'resistance', 'charge',
    'magnetic field', 'electric field', 'pressure', 'density', 'buoyant force', 'gravity',
    'friction', 'inertia', 'torque', 'work', 'power', 'heat', 'temperature', 'photon', 'electron',
    'proton', 'neutron', 'quark', 'lepton', 'boson', 'neutrino', 'fission', 'fusion', 'half-life',
    'refraction', 'reflection', 'diffraction', 'interference', 'polarization', 'resonance'],
  Mathematics: ['sum', 'difference', 'product', 'quotient', 'remainder', 'factor', 'multiple',
    'prime number', 'composite number', 'probability', 'mean', 'median', 'mode', 'slope',
    'intercept', 'derivative', 'integral', 'limit', 'matrix', 'determinant', 'vector', 'angle',
    'perimeter', 'area', 'volume', 'circumference', 'radius', 'diameter', 'hypotenuse', 'triangle',
    'square', 'rectangle', 'circle', 'polygon', 'fraction', 'decimal', 'percent', 'ratio'],
  'Earth and Space Science': ['planet', 'star', 'moon', 'sun', 'galaxy', 'universe', 'asteroid',
    'comet', 'meteor', 'satellite', 'orbit', 'eclipse', 'tide', 'rock', 'mineral', 'magma', 'lava',
    'volcano', 'earthquake', 'fault', 'sediment', 'soil', 'fossil', 'crust', 'mantle', 'core',
    'mountain', 'valley', 'canyon', 'delta', 'river', 'lake', 'ocean', 'sea', 'glacier', 'desert',
    'cloud', 'rain', 'snow', 'wind', 'storm', 'hurricane', 'tornado', 'lightning', 'thunder',
    'weather', 'climate', 'atmosphere', 'humidity', 'latitude', 'longitude', 'topographic map',
    'contour line', 'tributary', 'watershed', 'milky way', 'solar system', 'black hole',
    'supernova', 'nebula', 'white dwarf', 'red giant', 'neutron star', 'constellation'],
  Energy: ['renewable', 'nonrenewable', 'fossil fuel', 'coal', 'petroleum', 'natural gas',
    'gasoline', 'diesel', 'solar energy', 'wind energy', 'hydropower', 'hydroelectric',
    'geothermal', 'biomass', 'biofuel', 'ethanol', 'biodiesel', 'nuclear power', 'nuclear energy',
    'fuel cell', 'battery', 'batteries', 'generator', 'turbine', 'power plant', 'electric grid',
    'grid', 'smart grid', 'kilowatt', 'megawatt', 'gigawatt', 'kilowatt-hour', 'energy efficiency',
    'energy conservation', 'insulation', 'energy storage', 'flywheel', 'solar cell',
    'photovoltaic', 'photovoltaic cell', 'photovoltaics', 'solar panel', 'wind turbine',
    'wind farm', 'combustion', 'greenhouse gas', 'carbon dioxide', 'energy source']
};

const ASTRO_WORDS = ['astronomy', 'astronomer', 'astrophysics', 'stellar', 'galaxy', 'galaxies',
  'nebula', 'supernova', 'black hole', 'neutron star', 'white dwarf', 'red giant', 'planet',
  'planets', 'solar system', 'moon', 'star', 'stars', 'comet', 'asteroid', 'meteor', 'universe',
  'cosmos', 'cosmology', 'light year', 'parsec', 'constellation', 'telescope', 'orbit',
  'satellite', 'space', 'eclipse', 'solar wind', 'sunspot', 'solar flare', 'big bang',
  'milky way', 'dwarf planet', 'exoplanet', 'redshift', 'parallax', 'hubble', 'kepler'];

const EARTH_WORDS = ['rock', 'rocks', 'mineral', 'minerals', 'igneous', 'sedimentary', 'metamorphic',
  'magma', 'lava', 'volcano', 'volcanoes', 'earthquake', 'earthquakes', 'seismic', 'fault',
  'plate tectonics', 'tectonic', 'erosion', 'weathering', 'sediment', 'soil', 'fossil', 'fossils',
  'geology', 'geologic', 'crust', 'mantle', 'lithosphere', 'weather', 'climate', 'atmosphere',
  'hurricane', 'tornado', 'typhoon', 'cyclone', 'storm', 'thunderstorm', 'lightning', 'barometric',
  'humidity', 'dew point', 'latitude', 'longitude', 'topographic', 'contour', 'tsunami', 'geyser',
  'glacier', 'glaciers', 'permafrost', 'desert', 'rainforest', 'tundra', 'oceanography',
  'salinity', 'gulf stream', 'upwelling', 'trench', 'mid-ocean ridge', 'seafloor', 'meteorology',
  'tributary', 'watershed', 'cloud', 'clouds', 'rain', 'snow', 'hail', 'fog', 'barometer',
  'anemometer', 'psychrometer', 'seismology', 'rock cycle', 'water cycle', 'river', 'lake',
  'ocean', 'sea', 'mountain', 'valley', 'canyon', 'delta', 'glacier'];

// Strong answer-line patterns. Each returns a weight and a short reason.
function formulaToken (token) {
  const clean = token.replace(/[()[\]{},;:]+$/g, '').replace(/^[([{]+/g, '');
  if (clean.length < 2 || clean.length > 24) return false;
  if (!/[A-Z]/.test(clean)) return false;
  if (!/[0-9a-z]/.test(clean)) return false;
  let i = 0;
  let parts = 0;
  while (i < clean.length) {
    let symbol = clean[i];
    if (!/[A-Z]/.test(symbol)) return false;
    i++;
    if (i < clean.length && /[a-z]/.test(clean[i])) { symbol += clean[i]; i++; }
    if (!ELEMENT_SYMBOLS.has(symbol)) return false;
    parts++;
    while (i < clean.length && /[0-9]/.test(clean[i])) i++;
  }
  return parts >= 2 || /[0-9()[\]]/.test(clean);
}

function cleanAnswer (raw) {
  let text = String(raw ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const cut = text.search(/\s+\((?:also\s+accept|accept|do\s+not\s+accept|solution|note|read\s+as|prompt|anti-?prompt|or)\b\s*:?/i);
  if (cut > 0) text = text.slice(0, cut);
  return text;
}

function answerPatterns (text, question) {
  const out = [];
  const upper = text.toUpperCase();
  const tokens = text.replace(/^[WXYZ]\)\s*/i, '').split(/[\s,;/]+/).filter(Boolean);
  const formula = tokens.some(formulaToken);
  if (formula) out.push({ category: 'Chemistry', weight: 6, reason: 'chemical formula answer', strong: true });
  if (tokens.some(t => ELEMENT_SET.has(t.replace(/[^a-z]/gi, '').toLowerCase()) && /^[A-Za-z]+$/.test(t))) {
    out.push({ category: 'Chemistry', weight: 4, reason: 'element name answer', strong: true });
  }
  if (/\b(?:formula|symbol)\b/i.test(question) && /\b(?:chemical|element|compound|ion|molecule|acid|base)\b/i.test(question)) {
    out.push({ category: 'Chemistry', weight: 4, reason: 'formula/symbol question', strong: true });
  }

  // Mathematics: equations, expressions, coordinates, radicals, fractions and
  // pure numeric answers when the question asks for a calculation.
  const mathQuestion = /\b(?:calculate|compute|evaluate|simplify|solve|subtract|add|multiply|divide|sum|product|quotient|remainder|nearest|round|rounded|convert|how many|what is the value|what is the sum|what is the product|what is the difference|what is the quotient|what is the number|find the value|find the length|find the area|find the volume|find the perimeter|find the measure|what is the measure|in terms of|standard form|scientific notation|square root|cube root|fraction|decimal|percent|ratio|proportion)\b/i.test(question);
  if (/[=<>≤≥^√π]/.test(text) || /\b[xyz]\s*[+\-*/^]\b/i.test(text) || /^\(\s*[+-]?\d+(?:\.\d+)?\s*,\s*[+-]?\d+(?:\.\d+)?\s*\)$/.test(text) || /\b(?:sin|cos|tan|log|ln)\s*\(/i.test(text) || /^[+-]?\d+\s*\/\s*[+-]?\d+$/.test(text)) {
    out.push({ category: 'Mathematics', weight: 5, reason: 'equation/number expression answer', strong: true });
  }
  const pureNumber = /^[+-]?(?:\d+(?:[.,/]\d+)*|\d+\s+\d+\/\d+)\s*(?:%|º|°|degrees?|radians?|cm|mm|km|m|kg|g|mg|seconds?|minutes?|hours?|days?|years?|dollars?|cents?|units?)?(?:\s*\([^)]*\))?$/i.test(upper);
  if (pureNumber && mathQuestion) {
    out.push({ category: 'Mathematics', weight: 5, reason: 'numeric answer to calculation question', strong: false });
  } else if (pureNumber && /\b(?:number|numbers|digit|digits|zeroes|zeros|count|how many|total|average|mean|probability|percent|fraction|decimal|convert|round|rounded)\b/i.test(question)) {
    out.push({ category: 'Mathematics', weight: 3, reason: 'numeric answer to number question', strong: false });
  }

  const physicsUnit = /^(?:newton|newtons|joule|joules|watt|watts|volt|volts|ampere|amperes|amp|amps|ohm|ohms|coulomb|coulombs|farad|farads|henry|henries|tesla|teslas|weber|webers|hertz|pascal|pascals|meter|meters|metre|metres|kilogram|kilograms|kelvin|kelvins|mole|moles|candela|candelas|second|seconds|m\/s|m\/s2|kg m\/s|n s|j s|kwh|kilowatt-hour|kilowatt hour|btu)\b/i;
  if (physicsUnit.test(text.replace(/^[WXYZ]\)\s*/i, '')) && /\b(?:si unit|unit of|units of|measured in|measure of|base unit|what unit|which unit|si base unit)\b/i.test(question)) {
    out.push({ category: 'Physics', weight: 5, reason: 'SI/physical unit answer', strong: true });
  }
  return out;
}

function escapeRe (s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeText (text) {
  return String(text ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[‐‑‒–—]/g, '-')
    .replace(/\balkaline\s+earth\b/gi, 'alkalineearth')
    .replace(/\brare\s+earth\b/gi, 'rareearth')
    .replace(/['’]s\b/gi, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compile (phrases) {
  const uniq = [...new Set(phrases.map(p => normalizeText(p)).filter(Boolean))];
  const singles = uniq.filter(p => !p.includes(' '));
  const multis = uniq.filter(p => p.includes(' ')).sort((a, b) => b.length - a.length);
  return {
    singles: new Set(singles),
    multis: multis.map(p => new RegExp(`(?:^|\\s)${escapeRe(p)}(?:\\s|$)`, 'g'))
  };
}

const SIGNALS = Object.fromEntries(CATEGORIES.map(category => [category, {
  strong: compile(STRONG[category]),
  medium: compile(MEDIUM[category]),
  weak: compile(WEAK[category]),
  answerStrong: compile(ANSWER_STRONG[category] || []),
  answerMedium: compile(ANSWER_MEDIUM[category] || [])
}]));

function matchedPhrases (compiled, normalized) {
  const out = new Set();
  const words = normalized.split(' ').filter(Boolean);
  for (const word of words) {
    if (compiled.singles.has(word)) out.add(word);
  }
  for (const re of compiled.multis) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(normalized)) !== null) {
      out.add(m[0].trim());
      if (m.index === re.lastIndex) re.lastIndex++;
    }
  }
  return out;
}

// Source subject labels are a supporting signal only. GENERAL SCIENCE and
// PHYSICAL SCIENCE do not name one of the six areas, so they are ignored.
function sourceCategory (subj) {
  const s = String(subj ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s || s === 'general science' || s === 'physical science') return null;
  if (s === 'biology' || s === 'life science') return 'Biology';
  if (s === 'chemistry' || s === 'organic chemistry') return 'Chemistry';
  if (s === 'physics') return 'Physics';
  if (s === 'mathematics' || s === 'math' || s === 'maths' || s === 'computation' || s === 'computer science') return 'Mathematics';
  if (s === 'energy' || s === 'energy science') return 'Energy';
  if (s === 'earth science' || s === 'astronomy' || s === 'astrophysics' || s === 'geology' || s === 'meteorology' || s === 'oceanography' || s === 'earth and space' || s === 'earth and space science' || s === 'earth & space' || s === 'earth & space science') return 'Earth and Space Science';
  return null;
}

function scoreItem (item, questionText, answerText) {
  const stem = (() => {
    const parts = splitMultipleChoice(questionText);
    return normalizeText(parts.stem || questionText);
  })();
  const answerMain = cleanAnswer(answerText);
  const answerMainNorm = normalizeText(answerMain);
  const source = sourceCategory(item.subj);
  const scores = {};
  const details = {};

  for (const category of CATEGORIES) {
    const sig = SIGNALS[category];
    const qStrong = [...matchedPhrases(sig.strong, stem)];
    const qMedium = [...matchedPhrases(sig.medium, stem)];
    const qWeak = [...matchedPhrases(sig.weak, stem)];
    const aStrong = [...new Set([...matchedPhrases(sig.strong, answerMainNorm), ...matchedPhrases(sig.answerStrong, answerMainNorm)])];
    const aMedium = [...new Set([...matchedPhrases(sig.medium, answerMainNorm), ...matchedPhrases(sig.answerMedium, answerMainNorm)])];
    const aWeak = [...matchedPhrases(sig.weak, answerMainNorm)];
    const patternHits = answerPatterns(answerMain, stem);

    const base = 4 * qStrong.length + 2 * qMedium.length + 0.5 * qWeak.length +
      5 * aStrong.length + 2.5 * aMedium.length + 0.5 * aWeak.length;
    let patternScore = 0;
    let patternStrong = 0;
    const patternReasons = [];
    for (const p of patternHits.filter(p => p.category === category)) {
      patternScore = Math.max(patternScore, p.weight);
      if (p.strong) patternStrong++;
      patternReasons.push(p.reason);
    }
    // Source subject is support, not proof. It helps mixed questions pick a
    // side but cannot make a high-confidence change by itself.
    const sourceScore = source === category ? 2 : 0;
    const total = base + Math.min(patternScore, 6) + sourceScore;
    const strongHits = qStrong.length + aStrong.length + patternStrong;
    scores[category] = total;
    details[category] = {
      score: Number(total.toFixed(2)),
      strongHits,
      qStrong,
      aStrong,
      pattern: patternReasons,
      source: source === category
    };
  }

  const ranked = CATEGORIES.map(category => ({ category, ...details[category] }))
    .sort((a, b) => b.score - a.score);
  return { scores, details, ranked, source };
}

function classifyItem (item, questionText, answerText) {
  const current = item.c;
  const { ranked, source } = scoreItem(item, questionText, answerText);
  const best = ranked[0];
  const currentRank = ranked.find(r => r.category === current);
  if (!ALLOWED.has(current)) {
    return {
      current: current ?? null,
      suggested: best.category,
      confidence: 'high',
      score: best.score,
      currentScore: 0,
      margin: best.score,
      reason: current ? `invalid category; best match is ${best.category}` : `missing category; best match is ${best.category}`,
      best,
      ranked,
      source
    };
  }
  if (best.category === current) return null;

  const currentScore = currentRank?.score ?? 0;
  const currentStrong = currentRank?.strongHits ?? 0;
  const margin = best.score - currentScore;
  const second = ranked[1];
  const sourceTargets = source === best.category;
  const sourceCurrent = source === current;

  // High confidence needs real evidence for the new category and no defining
  // word for the stored category. A source subject label can support a clear
  // content match, but it cannot make a change by itself. Mixed questions stay
  // out of high confidence.
  const patternSupports = best.pattern.some(p => /chemical formula|element name|equation|numeric answer|SI\/physical unit/.test(p));
  const questionSupports = best.qStrong.length >= 1;
  const answerSupports = best.aStrong.length >= 1 || patternSupports;
  const contentClear = best.strongHits >= 2 && currentStrong === 0 &&
    questionSupports && answerSupports &&
    best.score >= 9 && margin >= 5 && second.score <= best.score - 4;
  const conflictClear = sourceTargets && currentStrong === 0 &&
    best.score >= 5 && margin >= 3 && second.score <= best.score - 2;
  const sourceThird = Boolean(source && source !== current && source !== best.category);
  const high = !sourceCurrent && !sourceThird && (contentClear || conflictClear);
  let confidence = 'low';
  if (high) {
    confidence = 'high';
  } else if ((sourceTargets && best.strongHits >= 1 && best.score >= 4 && margin >= 3) ||
    (questionSupports && best.strongHits >= 2 && best.score >= 7 && margin >= 3.5)) {
    confidence = 'medium';
  } else if (questionSupports && best.strongHits >= 1 && best.score >= 3.5 && margin >= 2) {
    confidence = 'low';
  } else {
    return null;
  }

  const reasons = [];
  if (best.qStrong.length) reasons.push(`question: ${best.qStrong.slice(0, 4).join(', ')}`);
  if (best.aStrong.length) reasons.push(`answer: ${best.aStrong.slice(0, 4).join(', ')}`);
  if (best.pattern.length) reasons.push(best.pattern.join(', '));
  if (best.source) reasons.push('source subject agrees');
  if (currentStrong > 0) reasons.push(`mixed: current has ${currentRank.qStrong.concat(currentRank.aStrong).slice(0, 3).join(', ')}`);
  if (sourceCurrent) reasons.push('source subject matches current');

  return {
    current,
    suggested: best.category,
    confidence,
    score: best.score,
    currentScore,
    margin: Number(margin.toFixed(2)),
    reason: reasons.join('; '),
    best,
    ranked,
    source
  };
}

function collectItems (data) {
  const items = [];
  for (const set of data.sets || []) {
    for (const packet of set.packets || []) {
      for (const kind of ['tossups', 'bonuses']) {
        for (const q of packet[kind] || []) {
          items.push({
            set: set.key || set.name || '',
            setName: set.name || '',
            packet: packet.number,
            kind: kind === 'tossups' ? 'tossup' : 'bonus',
            number: kind === 'tossups' ? q.n : (q.tn ?? q.n),
            questionNumber: kind === 'bonuses' ? q.n : null,
            item: q,
            id: `${set.key || set.name || ''}#${packet.number}:${kind === 'tossups' ? 'T' : 'B'}${kind === 'tossups' ? q.n : (q.tn ?? q.n)}${kind === 'bonuses' ? `:${q.n}` : ''}`
          });
        }
      }
    }
  }
  return items;
}

function subcategoryFor (category, questionText, answerText, oldSubcategory) {
  if (category === 'Mathematics' && /computer|algorithm|program|binary|hexadecimal|logic gate|data structure/i.test(questionText)) return 'Computer Science';
  if (category === 'Earth and Space Science') {
    const text = normalizeText(`${questionText} ${answerText}`);
    const astro = ASTRO_WORDS.some(w => new RegExp(`(?:^|\\s)${escapeRe(w)}(?:\\s|$)`).test(text));
    const earth = EARTH_WORDS.some(w => new RegExp(`(?:^|\\s)${escapeRe(w)}(?:\\s|$)`).test(text));
    if (astro && !earth) return 'Astronomy';
    if (earth && !astro) return 'Earth Science';
    if (oldSubcategory === 'Astronomy' || oldSubcategory === 'Earth Science' || oldSubcategory === 'Earth and Space Science') return oldSubcategory;
    return 'Earth Science';
  }
  if (category === 'Mathematics' && oldSubcategory === 'Computer Science') return 'Computer Science';
  return category;
}

function main () {
  const raw = zlib.gunzipSync(fs.readFileSync(DATA)).toString('utf8');
  const data = JSON.parse(raw);
  const items = collectItems(data);
  const findings = [];
  for (const entry of items) {
    const q = entry.item;
    const result = classifyItem(q, q.q || '', q.a || '');
    if (!result) continue;
    findings.push({
      id: entry.id,
      set: entry.set,
      setName: entry.setName,
      packet: entry.packet,
      kind: entry.kind,
      number: entry.number,
      questionNumber: entry.questionNumber,
      current: result.current,
      suggested: result.suggested,
      confidence: result.confidence,
      score: Number(result.score.toFixed(2)),
      currentScore: Number(result.currentScore.toFixed(2)),
      margin: result.margin,
      reason: result.reason,
      question: q.q || '',
      answer: q.a || '',
      subj: q.subj || '',
      subcategory: q.s || ''
    });
  }

  const counts = {
    questions: items.length,
    tossups: items.filter(i => i.kind === 'tossup').length,
    bonuses: items.filter(i => i.kind === 'bonus').length,
    high: findings.filter(f => f.confidence === 'high').length,
    medium: findings.filter(f => f.confidence === 'medium').length,
    low: findings.filter(f => f.confidence === 'low').length,
    totalFindings: findings.length
  };
  const invalid = findings.filter(f => !ALLOWED.has(f.current));
  const byPair = new Map();
  for (const f of findings) {
    const key = `${f.current} -> ${f.suggested}`;
    byPair.set(key, (byPair.get(key) || 0) + 1);
  }

  const high = findings.filter(f => f.confidence === 'high');
  const medium = findings.filter(f => f.confidence === 'medium');
  const low = findings.filter(f => f.confidence === 'low');

  console.log('Category audit — Science Bowl Reader');
  console.log('Data file: data/nsb-sample-packets.json.gz');
  console.log(`Questions: ${counts.questions} (${counts.tossups} toss-ups + ${counts.bonuses} bonuses)`);
  console.log(`High confidence: ${counts.high}`);
  console.log(`Medium confidence: ${counts.medium}`);
  console.log(`Low confidence: ${counts.low}`);
  console.log(`Total flagged for review: ${counts.totalFindings}`);
  if (invalid.length) console.log(`Invalid or missing category: ${invalid.length}`);
  console.log('\nSUGGESTED CHANGES (current -> suggested)');
  for (const [pair, count] of [...byPair.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`${pair.padEnd(40)} ${String(count).padStart(5)}`);
  }

  const printRows = (rows, limit = 30) => {
    if (!rows.length) {
      console.log('  none');
      return;
    }
    for (const f of rows.slice(0, limit)) {
      const kind = f.kind === 'tossup' ? `T${f.number}` : `B${f.number}:${f.questionNumber}`;
      console.log(`${f.confidence} | ${f.set} | R${f.packet} | ${kind} | ${f.current} -> ${f.suggested} | ${f.reason}`);
      console.log(`  Q: ${f.question.slice(0, 220)}`);
      console.log(`  A: ${f.answer.slice(0, 140)}`);
    }
    if (rows.length > limit) console.log(`  ... and ${rows.length - limit} more`);
  };

  console.log('\nHIGH CONFIDENCE (clearly in another category)');
  printRows(high);
  console.log('\nMEDIUM CONFIDENCE (review)');
  printRows(medium, 20);
  console.log('\nLOW CONFIDENCE (review)');
  printRows(low, 10);

  if (FIX) {
    const changed = [];
    for (const f of high) {
      const entry = items.find(i => i.id === f.id);
      if (!entry) continue;
      const q = entry.item;
      const oldCategory = q.c;
      const oldSubcategory = q.s;
      if (q.c === f.suggested) continue;
      q.c = f.suggested;
      q.s = subcategoryFor(f.suggested, q.q || '', q.a || '', oldSubcategory);
      changed.push({ id: f.id, oldCategory, newCategory: q.c, oldSubcategory, newSubcategory: q.s });
    }
    // A linked toss-up/bonus pair can carry the same wrong category. If both
    // sides are still in the old category and one side was fixed, move the
    // other side only when its content has no defining word for the old area.
    for (const set of data.sets || []) {
      for (const packet of set.packets || []) {
        const tossups = new Map((packet.tossups || []).map(t => [t.n, t]));
        for (const bonus of packet.bonuses || []) {
          const tossup = tossups.get(bonus.tn);
          if (!tossup || tossup.c === bonus.c) continue;
          const fixedTossup = changed.find(c => c.id === `${set.key}#${packet.number}:T${tossup.n}`);
          const fixedBonus = changed.find(c => c.id === `${set.key}#${packet.number}:B${bonus.tn}:${bonus.n}`);
          if (fixedTossup && bonus.c === fixedTossup.oldCategory) {
            if (!scoreItem(bonus, bonus.q || '', bonus.a || '').details[bonus.c]?.strongHits) {
              bonus.c = fixedTossup.newCategory;
              bonus.s = subcategoryFor(bonus.c, bonus.q || '', bonus.a || '', bonus.s);
              changed.push({ id: `${set.key}#${packet.number}:B${bonus.tn}:${bonus.n}`, oldCategory: fixedTossup.oldCategory, newCategory: bonus.c, linked: true });
            }
          } else if (fixedBonus && tossup.c === fixedBonus.oldCategory) {
            if (!scoreItem(tossup, tossup.q || '', tossup.a || '').details[tossup.c]?.strongHits) {
              tossup.c = fixedBonus.newCategory;
              tossup.s = subcategoryFor(tossup.c, tossup.q || '', tossup.a || '', tossup.s);
              changed.push({ id: `${set.key}#${packet.number}:T${tossup.n}`, oldCategory: fixedBonus.oldCategory, newCategory: tossup.c, linked: true });
            }
          }
        }
      }
    }
    const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(data)), { level: 9 });
    fs.writeFileSync(DATA, compressed);
    console.log(`\nApplied ${changed.length} high-confidence category change(s).`);
  }

  if (JSON_OUT) {
    const payload = {
      generatedAt: new Date().toISOString(),
      counts,
      byPair: Object.fromEntries(byPair),
      findings
    };
    fs.writeFileSync(JSON_OUT, JSON.stringify(payload, null, 2));
    console.log(`\nJSON report written to ${JSON_OUT}`);
  }

  // Exit nonzero only while high-confidence mismatches remain. Medium and low
  // findings are listed for human review and do not fail the audit.
  process.exitCode = high.length > 0 && !FIX ? 1 : 0;
  return { counts, findings, high };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}

export { classifyItem, collectItems, main, scoreItem, sourceCategory, subcategoryFor };
