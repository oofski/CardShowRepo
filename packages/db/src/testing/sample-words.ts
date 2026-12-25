import type { Sport } from '@app/domain';

interface SampleSport {
  sport: Sport;
  /** 2023-24 and not 2023. */
  hasSeasons: boolean;
  players: string[];
  /** Brand and set. */
  releases: [string, string][];
}

// In every list the first ones are picked most often. Players, brands and sets are real, because a search has
// to cope with real names. Everything else is made up.
export const SAMPLE_SPORTS: SampleSport[] = [
  {
    sport: 'baseball',
    hasSeasons: false,
    players:
      'Shohei Ohtani,Mike Trout,Aaron Judge,Ronald Acuña Jr.,Juan Soto,Julio Rodríguez,Paul Skenes,Bobby Witt Jr.,Elly De La Cruz,Gunnar Henderson,Ken Griffey Jr.,Derek Jeter,Mookie Betts,Vladimir Guerrero Jr.,Mickey Mantle,Nolan Ryan,Ichiro,José Ramírez'.split(
        ',',
      ),
    releases: [
      ['Topps', 'Chrome'],
      ['Topps', 'Series 1'],
      ['Topps', 'Update'],
      ['Bowman', 'Chrome'],
      ['Topps', 'Series 2'],
      ['Topps', 'Heritage'],
      ['Bowman', 'Draft'],
      ['Topps', 'Allen & Ginter'],
      ['Topps', 'Stadium Club'],
      ['Upper Deck', 'SP Authentic'],
      ['Fleer', 'Ultra'],
    ],
  },
  {
    sport: 'basketball',
    hasSeasons: true,
    players:
      "Victor Wembanyama,LeBron James,Michael Jordan,Stephen Curry,Luka Dončić,Nikola Jokić,Giannis Antetokounmpo,Kobe Bryant,Anthony Edwards,Caitlin Clark,Cooper Flagg,Jayson Tatum,Shai Gilgeous-Alexander,Kevin Durant,Magic Johnson,Larry Bird,Shaquille O'Neal".split(
        ',',
      ),
    releases: [
      ['Panini', 'Prizm'],
      ['Panini', 'Select'],
      ['Panini', 'Donruss Optic'],
      ['Topps', 'Chrome'],
      ['Panini', 'Mosaic'],
      ['Panini', 'National Treasures'],
      ['Fleer', 'Metal Universe'],
      ['Topps', 'Finest'],
      ['Panini', 'Hoops'],
    ],
  },
  {
    sport: 'football',
    hasSeasons: false,
    players:
      "Patrick Mahomes II,Tom Brady,C.J. Stroud,Caleb Williams,Jayden Daniels,Josh Allen,Joe Burrow,Justin Jefferson,Lamar Jackson,Drake Maye,Marvin Harrison Jr.,Bo Nix,Peyton Manning,Joe Montana,Jerry Rice,Ja'Marr Chase,CeeDee Lamb,Barry Sanders".split(
        ',',
      ),
    releases: [
      ['Panini', 'Prizm'],
      ['Panini', 'Donruss'],
      ['Panini', 'Select'],
      ['Panini', 'Contenders'],
      ['Topps', 'Chrome'],
      ['Panini', 'Phoenix'],
      ['Panini', 'Score'],
    ],
  },
  {
    sport: 'hockey',
    hasSeasons: true,
    players:
      'Connor Bedard,Connor McDavid,Wayne Gretzky,Sidney Crosby,Alexander Ovechkin,Auston Matthews,Macklin Celebrini,Cale Makar'.split(
        ',',
      ),
    releases: [
      ['Upper Deck', 'Series 1'],
      ['Upper Deck', 'Series 2'],
      ['O-Pee-Chee', 'Platinum'],
      ['Upper Deck', 'SP Authentic'],
    ],
  },
  {
    sport: 'soccer',
    hasSeasons: false,
    players:
      'Lionel Messi,Cristiano Ronaldo,Kylian Mbappé,Lamine Yamal,Erling Haaland,Jude Bellingham,Pelé,Vinícius Júnior'.split(
        ',',
      ),
    releases: [
      ['Topps', 'Chrome UEFA Champions League'],
      ['Panini', 'Prizm World Cup'],
      ['Topps', 'Merlin Chrome'],
    ],
  },
];

/** For players that do not exist. */
export const FIRST_NAMES =
  'Luis,Tyler,Marcus,Jake,Carlos,Brandon,Dylan,Andre,Kyle,Evan,Miguel,Trey,Isaiah,Cole,Xavier,Noah,Owen,Mason,Darius,Wyatt,Nico,Rafael,Oscar,Kai,Elijah,Tanner,Colton,Emil,Anton,Sven'.split(
    ',',
  );
export const LAST_NAMES =
  'Alderfield,Brightwater,Castellón,Dunmore,Eastholm,Fairbrook,Gálvez,Hollowell,Ironwood,Jaspers,Kestrel,Lindqvist,Marlowe,Northcott,Oakhurst,Peñaloza,Quillen,Ravenhill,Silverton,Thornbury,Underhill,Valebrook,Westerly,Yarborough,Zamorano,Ashgrove,Birchwood,Cliffside,Driftwood,Elmhurst,Foxworth,Greenleaf,Hartfield,Inglewood,Juniper,Kingsley,Longmire,Meadows,Nightingale,Overbrook'.split(
    ',',
  );

// Empty stands for the base set, no variation or no parallel, which most cards have.
const none = (count: number) => Array.from({ length: count }, () => '');
export const INSERTS = [
  ...none(9),
  ...'Chrome Autographs,Rookie Autographs,1989 Topps Baseball,Home Field Advantage,Downtown,Kaboom!,Rookie Patch Autographs,Future Stars,Rookie Ticket Autographs,Net Marvels'.split(
    ',',
  ),
];
export const VARIATIONS = [...none(9), 'Image Variation', 'SSP', 'Short Print'];
export const PARALLELS = [
  ...none(6),
  ...'Refractor,Silver Prizm,Gold,Gold Refractor,Blue Refractor,Green,Red White & Blue,Orange Refractor,Black,Superfractor,X-Fractor,Purple Shock,Pink Ice,Holo,Sepia Refractor,Aqua,Wave Refractor,Mojo,Tiger Stripe'.split(
    ',',
  ),
];
export const NUMBER_PREFIXES = ['US', 'BCP-', 'RC-', 'BD-', 'HR-', 'T-', 'CPA-'];

export const SHOP_NAMES =
  'Corner,Blue Door,North Side,Riverside,Main Street,Old Mill,Lakeview'.split(',');
export const CITIES: { city: string; region: string; timeZone: string }[] = [
  { city: 'Chicago', region: 'IL', timeZone: 'America/Chicago' },
  { city: 'Dallas', region: 'TX', timeZone: 'America/Chicago' },
  { city: 'Philadelphia', region: 'PA', timeZone: 'America/New_York' },
  { city: 'Denver', region: 'CO', timeZone: 'America/Denver' },
  { city: 'Anaheim', region: 'CA', timeZone: 'America/Los_Angeles' },
  { city: 'Toronto', region: 'ON', timeZone: 'America/Toronto' },
];
