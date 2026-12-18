/**
 * Spot checks from issue #49. Run: npx ts-node scripts/verifyCanonicalVenues.ts
 */

import assert from "assert";
import {
  isPlaceholderVenue,
  normalizeStreet,
  planCanonicalVenues,
  shouldMergeAtSameAddress,
  slugifyVenue,
  VenueObservation,
  PlannedCanonicalVenue,
  CanonicalLocationContext,
} from "../src/services/canonicalVenues";

let failures = 0;

const check = (name: string, fn: () => void): void => {
  try {
    fn();
    console.log(`ok  ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${name}`);
    console.error(error instanceof Error ? error.message : error);
  }
};

const venue = (
  venueId: string,
  name: string,
  address: string | null,
  count: number,
  city: string | null = null,
  state: string | null = null
): VenueObservation => ({
  venueId,
  name,
  address,
  city,
  state,
  upcomingCount: count,
});

const clusterOf = (
  planned: PlannedCanonicalVenue[],
  venueId: string
): PlannedCanonicalVenue => {
  const found = planned.find((cluster) => cluster.venueIds.includes(venueId));
  assert.ok(found, `missing cluster for ${venueId}`);
  return found as PlannedCanonicalVenue;
};

const sameCluster = (
  planned: PlannedCanonicalVenue[],
  ids: string[]
): PlannedCanonicalVenue => {
  const first = clusterOf(planned, ids[0]);
  ids.slice(1).forEach((id) => {
    assert.strictEqual(clusterOf(planned, id).id, first.id, id);
  });
  return first;
};

const differentClusters = (
  planned: PlannedCanonicalVenue[],
  left: string,
  right: string
): void => {
  assert.notStrictEqual(
    clusterOf(planned, left).id,
    clusterOf(planned, right).id
  );
};

const plan = (
  location: CanonicalLocationContext,
  venues: VenueObservation[]
): PlannedCanonicalVenue[] => planCanonicalVenues(venues, location, [], []);

check("slugifyVenue", () => {
  assert.strictEqual(slugifyVenue("Belly Up"), "belly-up");
  assert.strictEqual(slugifyVenue("AT&T Stadium"), "at-t-stadium");
  assert.strictEqual(slugifyVenue("Café Élan"), "cafe-elan");
  assert.strictEqual(slugifyVenue("00:00"), "00-00");
  assert.strictEqual(slugifyVenue("Orchestra Hall-MN"), "orchestra-hall-mn");
  assert.strictEqual(slugifyVenue("  ---  "), "");
  assert.strictEqual(slugifyVenue("Nova SD"), "nova-sd");
});

check("normalizeStreet", () => {
  assert.strictEqual(normalizeStreet(null), "");
  assert.strictEqual(normalizeStreet("Red Rocks Park"), "");
  assert.strictEqual(normalizeStreet("Los Angeles, CA, USA"), "");
  assert.strictEqual(
    normalizeStreet("143 S. Cedros Ave"),
    normalizeStreet("143 South Cedros Avenue")
  );
  assert.strictEqual(
    normalizeStreet("143 S Cedros Ave, Solana Beach, CA 92075, USA"),
    "143 s cedros ave"
  );
  assert.strictEqual(
    normalizeStreet("1055 Fifth Ave, San Diego, CA 92101, USA"),
    normalizeStreet("1055 5th Avenue")
  );
  assert.strictEqual(normalizeStreet("1055 5th Avenue"), "1055 5th ave");
  assert.strictEqual(
    normalizeStreet("454 Sixth Ave., San Diego, CA 92101"),
    "454 6th ave"
  );
  assert.strictEqual(
    normalizeStreet("52-19 Flushing Ave, Maspeth, NY 11378, USA"),
    "52-19 flushing ave"
  );
  assert.strictEqual(
    normalizeStreet("1604 Eighth Ave South"),
    normalizeStreet("1604 8th Ave S, Nashville, TN 37203, USA")
  );
  assert.strictEqual(normalizeStreet("92 Pryor Street SW"), "92 pryor st sw");
  assert.strictEqual(
    normalizeStreet("400 W Disney Way, #337"),
    "400 w disney way"
  );
  assert.strictEqual(normalizeStreet("400 Disney Way #337"), "400 disney way");
  assert.strictEqual(normalizeStreet("123 Main Street Suite 4"), "123 main st");
  assert.strictEqual(normalizeStreet("123 Main St #4"), "123 main st");
  assert.strictEqual(
    normalizeStreet("18300 W. Alameda Parkway"),
    "18300 w alameda pkwy"
  );
  assert.strictEqual(
    normalizeStreet("529 Flat Shoals Ave SE, Atlanta, GA 30316, USA"),
    "529 flat shoals ave se"
  );
  assert.strictEqual(
    normalizeStreet("123, Rue de Rivoli, Paris"),
    "123 rue de rivoli"
  );
  assert.strictEqual(
    normalizeStreet("1340 Manufacturing St"),
    normalizeStreet("1340 Manufacturing St, Dallas, TX 75207, USA")
  );
  assert.strictEqual(
    normalizeStreet("37 John St."),
    normalizeStreet("37 John St, Charleston, SC 29403, USA")
  );
});

check("isPlaceholderVenue", () => {
  const la = "Los Angeles";
  const ca = "California";
  assert.strictEqual(
    isPlaceholderVenue(
      { name: "Los Angeles", address: "Los Angeles, CA, USA" },
      la,
      ca
    ),
    true
  );
  assert.strictEqual(
    isPlaceholderVenue(
      {
        name: "Downtown Los Angeles",
        address: "Downtown Los Angeles, Los Angeles, CA, USA",
      },
      la,
      ca
    ),
    true
  );
  assert.strictEqual(
    isPlaceholderVenue(
      { name: "New York, NY", address: "New York, NY, USA" },
      "New York City",
      "New York"
    ),
    true
  );
  assert.strictEqual(
    isPlaceholderVenue(
      { name: "Live Stream", address: null },
      "Houston",
      "Texas"
    ),
    true
  );
  assert.strictEqual(
    isPlaceholderVenue({ name: "TBA", address: null }, la, ca),
    true
  );
  assert.strictEqual(
    isPlaceholderVenue({ name: "???", address: null }, la, ca),
    true
  );
  assert.strictEqual(
    isPlaceholderVenue(
      { name: "Brooklyn", address: "Brooklyn, NY, USA" },
      "New York City",
      "New York"
    ),
    true
  );
  assert.strictEqual(
    isPlaceholderVenue(
      { name: "Miami", address: "Miami, FL, USA" },
      "Miami",
      "Florida"
    ),
    true
  );
  assert.strictEqual(
    isPlaceholderVenue(
      { name: "Davenport", address: "Davenport, IA, USA" },
      "Quad Cities",
      "Iowa"
    ),
    true
  );
  assert.strictEqual(
    isPlaceholderVenue(
      { name: "St. Paul", address: "St. Paul, MN, USA" },
      "Minneapolis",
      "Minnesota"
    ),
    true
  );
  assert.strictEqual(
    isPlaceholderVenue(
      { name: "1720", address: "1720 E 16th St, Los Angeles, CA 90021, USA" },
      la,
      ca
    ),
    false
  );
  assert.strictEqual(
    isPlaceholderVenue(
      {
        name: "529",
        address: "529 Flat Shoals Ave SE, Atlanta, GA 30316, USA",
      },
      "Atlanta",
      "Georgia"
    ),
    false
  );
  assert.strictEqual(
    isPlaceholderVenue(
      {
        name: "00:00",
        address: "21-38 44th Rd, Long Island City, NY 11101, USA",
      },
      "New York City",
      "New York"
    ),
    false
  );
  assert.strictEqual(
    isPlaceholderVenue(
      { name: "Red Rocks Amphitheatre", address: "Red Rocks Park" },
      "Denver",
      "Colorado"
    ),
    false
  );
  assert.strictEqual(
    isPlaceholderVenue(
      {
        name: "Red Rocks Amphitheatre",
        address: "18300 W Alameda Pkwy, Morrison, CO 80465, USA",
      },
      "Denver",
      "Colorado"
    ),
    false
  );
  assert.strictEqual(
    isPlaceholderVenue(
      { name: "Moda Center", address: "One Center Court, Suite 100" },
      "Portland",
      "Oregon"
    ),
    false
  );
  assert.strictEqual(
    isPlaceholderVenue(
      { name: "AT&T Stadium", address: "One AT&T Way" },
      "Dallas",
      "Texas"
    ),
    false
  );
  assert.strictEqual(
    isPlaceholderVenue(
      { name: "Orchestra Hall-MN", address: null },
      "Minneapolis",
      "Minnesota"
    ),
    false
  );
});

check("shouldMergeAtSameAddress", () => {
  const belly = { name: "Belly Up", city: "Solana Beach", state: "California" };
  const tavern = {
    name: "Belly Up Tavern",
    city: "Solana Beach",
    state: "California",
  };
  const solana = {
    name: "Belly Up Solana Beach",
    city: "Solana Beach",
    state: "California",
  };
  assert.strictEqual(
    shouldMergeAtSameAddress(belly, tavern, "San Diego"),
    true
  );
  assert.strictEqual(
    shouldMergeAtSameAddress(belly, solana, "San Diego"),
    true
  );
  assert.strictEqual(
    shouldMergeAtSameAddress(tavern, solana, "San Diego"),
    true
  );
  assert.strictEqual(
    shouldMergeAtSameAddress(
      { name: "Nova SD" },
      { name: "Nova SD" },
      "San Diego"
    ),
    true
  );
  assert.strictEqual(
    shouldMergeAtSameAddress(
      { name: "House of Blues San Diego", city: "San Diego" },
      {
        name: "Voodoo Room at the House of Blues San Diego",
        city: "San Diego",
      },
      "San Diego"
    ),
    false
  );
  assert.strictEqual(
    shouldMergeAtSameAddress(
      { name: "Marquee Nightclub", city: "Las Vegas" },
      { name: "Marquee Dayclub", city: "Las Vegas" },
      "Las Vegas"
    ),
    false
  );
  assert.strictEqual(
    shouldMergeAtSameAddress(
      { name: "Omnia Las Vegas", city: "Las Vegas" },
      { name: "The Colosseum at Caesars Palace", city: "Las Vegas" },
      "Las Vegas"
    ),
    false
  );
  assert.strictEqual(
    shouldMergeAtSameAddress(
      { name: "SILO", city: "Dallas", state: "TX" },
      { name: "SILO Dallas", city: "Dallas", state: "TX" },
      "Dallas"
    ),
    true
  );
  assert.strictEqual(
    shouldMergeAtSameAddress(
      { name: "SILO Dallas", city: "Dallas" },
      { name: "Ductwork at SILO Dallas" },
      "Dallas"
    ),
    false
  );
  assert.strictEqual(
    shouldMergeAtSameAddress(
      { name: "Knockdown Center", city: "Queens" },
      { name: "BASEMENT NY", city: "Queens" },
      "New York City"
    ),
    false
  );
  assert.strictEqual(
    shouldMergeAtSameAddress(
      { name: "Knockdown Center" },
      { name: "Ruins at Knockdown Center" },
      "New York City"
    ),
    false
  );
  assert.strictEqual(
    shouldMergeAtSameAddress(
      { name: "The Masquerade - Hell", city: "Atlanta" },
      { name: "The Masquerade - Purgatory", city: "Atlanta" },
      "Atlanta"
    ),
    false
  );
  assert.strictEqual(
    shouldMergeAtSameAddress(
      { name: "Brighton Music Hall", city: "Boston" },
      { name: "Brighton Music Hall presented by Citizens", city: "Boston" },
      "Boston"
    ),
    true
  );
  assert.strictEqual(
    shouldMergeAtSameAddress(
      {
        name: "Charleston Music Hall",
        city: "Charleston",
        state: "South Carolina",
      },
      { name: "The Charleston Music Hall", city: "Charleston", state: "SC" },
      "Charleston"
    ),
    true
  );
  assert.strictEqual(
    shouldMergeAtSameAddress(
      { name: "House of Blues Chicago" },
      { name: "Foundation Room at House of Blues Chicago" },
      "Chicago"
    ),
    false
  );
  assert.strictEqual(
    shouldMergeAtSameAddress(
      { name: "The Cambridge Room at House Of Blues", city: "Dallas" },
      { name: "House of Blues Dallas", city: "Dallas" },
      "Dallas"
    ),
    false
  );
});

check("san diego clusters", () => {
  const cedros = "143 S Cedros Ave, Solana Beach, CA 92075, USA";
  const fifth = "1055 Fifth Ave, San Diego, CA 92101, USA";
  const fifthShort = "1055 5th Avenue";
  const planned = plan({ city: "San Diego", state: "California" }, [
    venue(
      "belly",
      "Belly Up",
      "143 S. Cedros Ave",
      117,
      "Solana Beach",
      "California"
    ),
    venue(
      "tavern",
      "Belly Up Tavern",
      "143 S Cedros Ave",
      18,
      "Solana Beach",
      "California"
    ),
    venue(
      "solana",
      "Belly Up Solana Beach",
      cedros,
      1,
      "Solana Beach",
      "California"
    ),
    venue("nova1", "Nova SD", "454 Sixth Ave", 26, "San Diego", "CA"),
    venue(
      "nova2",
      "Nova SD",
      "454 Sixth Ave, San Diego, CA 92101, USA",
      26,
      "San Diego",
      "California"
    ),
    venue(
      "nova3",
      "Nova SD",
      "454 Sixth Ave., San Diego, CA 92101",
      2,
      "San Diego",
      "California"
    ),
    venue(
      "hob1",
      "House of Blues San Diego",
      fifth,
      3,
      "San Diego",
      "California"
    ),
    venue(
      "hob2",
      "House of Blues San Diego",
      fifthShort,
      47,
      "San Diego",
      "CA"
    ),
    venue(
      "voodoo",
      "Voodoo Room at the House of Blues San Diego",
      fifthShort,
      49,
      "San Diego",
      "CA"
    ),
  ]);
  const belly = sameCluster(planned, ["belly", "tavern", "solana"]);
  assert.strictEqual(belly.slug, "belly-up");
  assert.strictEqual(belly.displayName, "Belly Up");
  assert.strictEqual(belly.isPlaceholder, false);
  const nova = sameCluster(planned, ["nova1", "nova2", "nova3"]);
  assert.strictEqual(nova.slug, "nova-sd");
  const hob = sameCluster(planned, ["hob1", "hob2"]);
  assert.strictEqual(hob.isPlaceholder, false);
  differentClusters(planned, "hob2", "voodoo");
  differentClusters(planned, "belly", "nova1");
});

check("las vegas and dallas clusters", () => {
  const blvd = "3708 S Las Vegas Blvd, Las Vegas, NV 89109, USA";
  const caesars = "3570 S Las Vegas Blvd, Las Vegas, NV 89109, USA";
  const vegas = plan({ city: "Las Vegas", state: "Nevada" }, [
    venue("night", "Marquee Nightclub", blvd, 48, "Las Vegas", "Nevada"),
    venue("day", "Marquee Dayclub", blvd, 19, "Las Vegas", "Nevada"),
    venue("omnia1", "Omnia Las Vegas", caesars, 43, "Las Vegas", "Nevada"),
    venue(
      "omnia2",
      "Omnia Las Vegas",
      "3570 Las Vegas Blvd",
      2,
      "Las Vegas",
      "Nevada"
    ),
    venue(
      "colosseum",
      "The Colosseum at Caesars Palace",
      "3570 S Las Vegas Blvd",
      2,
      "Las Vegas",
      "Nevada"
    ),
  ]);
  differentClusters(vegas, "night", "day");
  sameCluster(vegas, ["omnia1", "omnia2"]);
  differentClusters(vegas, "omnia1", "colosseum");

  const siloStreet = "1340 Manufacturing St, Dallas, TX 75207, USA";
  const dallas = plan({ city: "Dallas", state: "Texas" }, [
    venue("silo", "SILO", "1340 Manufacturing St", 41, "Dallas", "TX"),
    venue("silo-dallas", "SILO Dallas", siloStreet, 35),
    venue("duct", "Ductwork at SILO Dallas", siloStreet, 23),
    venue("att1", "AT&T Stadium", "One AT&T Way", 11, "Arlington", "Texas"),
    venue("att2", "AT&T Stadium", "One AT&T Way", 7, "Arlington", "Texas"),
  ]);
  const silo = sameCluster(dallas, ["silo", "silo-dallas"]);
  assert.strictEqual(silo.isPlaceholder, false);
  differentClusters(dallas, "silo", "duct");
  const att = sameCluster(dallas, ["att1", "att2"]);
  assert.strictEqual(att.isPlaceholder, false);
});

check("nyc atlanta boston charleston placeholders", () => {
  const flushing = "52-19 Flushing Ave, Maspeth, NY 11378, USA";
  const nyc = plan({ city: "New York City", state: "New York" }, [
    venue("knock", "Knockdown Center", flushing, 22, "Queens", "New York"),
    venue("base", "BASEMENT NY", flushing, 12, "Queens", "New York"),
    venue(
      "ruins",
      "Ruins at Knockdown Center",
      flushing,
      1,
      "Queens",
      "New York"
    ),
    venue(
      "ny",
      "New York, NY",
      "New York, NY, USA",
      10,
      "New York",
      "New York"
    ),
    venue(
      "zero",
      "00:00",
      "21-38 44th Rd, Long Island City, NY 11101, USA",
      3,
      "Queens",
      "New York"
    ),
  ]);
  differentClusters(nyc, "knock", "base");
  differentClusters(nyc, "knock", "ruins");
  assert.strictEqual(clusterOf(nyc, "ny").isPlaceholder, true);
  assert.strictEqual(clusterOf(nyc, "zero").isPlaceholder, false);

  const pryor = "92 Pryor Street SW";
  const atlanta = plan({ city: "Atlanta", state: "Georgia" }, [
    venue("hell", "The Masquerade - Hell", pryor, 40, "Atlanta", "GA"),
    venue(
      "purgatory",
      "The Masquerade - Purgatory",
      pryor,
      35,
      "Atlanta",
      "GA"
    ),
    venue(
      "altar",
      "The Masquerade  - Altar",
      "50 Lower Alabama Street",
      22,
      "Atlanta",
      "GA"
    ),
    venue(
      "parent",
      "The Masquerade",
      "50 Lower Alabama Street, Atlanta, GA 30303, USA",
      3
    ),
    venue(
      "five",
      "529",
      "529 Flat Shoals Ave SE, Atlanta, GA 30316, USA",
      3,
      "Atlanta",
      "Georgia"
    ),
  ]);
  differentClusters(atlanta, "hell", "purgatory");
  differentClusters(atlanta, "altar", "parent");
  assert.strictEqual(clusterOf(atlanta, "five").isPlaceholder, false);

  const boston = plan({ city: "Boston", state: "Massachusetts" }, [
    venue(
      "hall",
      "Brighton Music Hall",
      "158 Brighton Ave, Boston, MA 02134, USA",
      4
    ),
    venue(
      "citizens",
      "Brighton Music Hall presented by Citizens",
      "158 Brighton Avenue",
      66,
      "Boston",
      "MA"
    ),
  ]);
  const brighton = sameCluster(boston, ["hall", "citizens"]);
  assert.strictEqual(brighton.displayName, "Brighton Music Hall");
  assert.strictEqual(brighton.slug, "brighton-music-hall");

  const charleston = plan({ city: "Charleston", state: "South Carolina" }, [
    venue(
      "cmh",
      "Charleston Music Hall",
      "37 John St, Charleston, SC 29403, USA",
      3,
      "Charleston",
      "South Carolina"
    ),
    venue(
      "the-cmh",
      "The Charleston Music Hall",
      "37 John St.",
      45,
      "Charleston",
      "SC"
    ),
  ]);
  sameCluster(charleston, ["cmh", "the-cmh"]);

  const losAngeles = plan({ city: "Los Angeles", state: "California" }, [
    venue("la", "Los Angeles", "Los Angeles, CA, USA", 36),
    venue(
      "dtla",
      "Downtown Los Angeles",
      "Downtown Los Angeles, Los Angeles, CA, USA",
      17
    ),
    venue("a", "1720", "1720 E 16th St, Los Angeles, CA 90021, USA", 15),
    venue("b", "1720", "1720 E 16th St", 2, "Los Angeles", "CA"),
    venue("stream", "Live Stream", null, 1),
  ]);
  assert.strictEqual(clusterOf(losAngeles, "la").isPlaceholder, true);
  assert.strictEqual(clusterOf(losAngeles, "dtla").isPlaceholder, true);
  assert.strictEqual(clusterOf(losAngeles, "stream").isPlaceholder, true);
  differentClusters(losAngeles, "la", "dtla");
  const numbered = sameCluster(losAngeles, ["a", "b"]);
  assert.strictEqual(numbered.isPlaceholder, false);
  assert.strictEqual(numbered.slug, "1720");

  const denver = plan({ city: "Denver", state: "Colorado" }, [
    venue(
      "rr1",
      "Red Rocks Amphitheatre",
      "Red Rocks Park",
      66,
      "Morrison",
      "Colorado"
    ),
    venue(
      "rr2",
      "Red Rocks Amphitheatre",
      "18300 W Alameda Pkwy, Morrison, CO 80465, USA",
      16
    ),
    venue(
      "rr3",
      "Red Rocks Amphitheatre",
      "18300 W. Alameda Parkway",
      14,
      "Morrison",
      "Colorado"
    ),
  ]);
  const rocks = sameCluster(denver, ["rr1", "rr2", "rr3"]);
  assert.strictEqual(rocks.isPlaceholder, false);
  assert.strictEqual(rocks.normalizedStreet, "18300 w alameda pkwy");

  const portland = plan({ city: "Portland", state: "Oregon" }, [
    venue(
      "moda",
      "Moda Center",
      "One Center Court, Suite 100",
      17,
      "Portland",
      "OR"
    ),
  ]);
  assert.strictEqual(clusterOf(portland, "moda").isPlaceholder, false);

  const minneapolis = plan({ city: "Minneapolis", state: "Minnesota" }, [
    venue("orch", "Orchestra Hall-MN", null, 30, "Minneapolis", "MN"),
  ]);
  assert.strictEqual(clusterOf(minneapolis, "orch").isPlaceholder, false);
});

check("locked slug is never rewritten", () => {
  const venues = [
    venue("belly", "Belly Up", "143 S Cedros Ave", 1, "Solana Beach", "CA"),
    venue(
      "tavern",
      "Belly Up Tavern",
      "143 S Cedros Ave",
      50,
      "Solana Beach",
      "CA"
    ),
  ];
  const location = { city: "San Diego", state: "California" };
  const planned = planCanonicalVenues(
    venues,
    location,
    [
      {
        id: "canon-old",
        slug: "belly-up",
        createdAt: "2020-01-01T00:00:00.000Z",
      },
    ],
    [{ venueId: "belly", canonicalVenueId: "canon-old" }]
  );
  assert.strictEqual(planned.length, 1);
  assert.strictEqual(planned[0].id, "canon-old");
  assert.strictEqual(planned[0].slug, "belly-up");
  assert.strictEqual(planned[0].reused, true);
  assert.strictEqual(planned[0].displayName, "Belly Up Tavern");
  assert.deepStrictEqual(planned[0].venueIds.sort(), ["belly", "tavern"]);
});

check("merged canonical rows keep the oldest slug", () => {
  const venues = [
    venue("a", "Nova SD", "454 Sixth Ave", 10, "San Diego", "CA"),
    venue("b", "Nova SD", "454 Sixth Ave", 4, "San Diego", "CA"),
  ];
  const planned = planCanonicalVenues(
    venues,
    { city: "San Diego", state: "California" },
    [
      { id: "newer", slug: "nova-sd-b", createdAt: "2024-01-01T00:00:00.000Z" },
      { id: "older", slug: "nova-sd", createdAt: "2020-06-01T00:00:00.000Z" },
    ],
    [
      { venueId: "a", canonicalVenueId: "older" },
      { venueId: "b", canonicalVenueId: "newer" },
    ]
  );
  assert.strictEqual(planned.length, 1);
  assert.strictEqual(planned[0].id, "older");
  assert.strictEqual(planned[0].slug, "nova-sd");
});

check("new clusters suffix slugs on collision", () => {
  let seq = 0;
  const planned = planCanonicalVenues(
    [venue("nova", "Nova SD", "454 Sixth Ave", 3, "San Diego", "CA")],
    { city: "San Diego", state: "California" },
    [{ id: "taken", slug: "nova-sd", createdAt: "2020-01-01T00:00:00.000Z" }],
    [],
    () => {
      seq += 1;
      return `new-${seq}`;
    }
  );
  assert.strictEqual(planned.length, 1);
  assert.strictEqual(planned[0].id, "new-1");
  assert.strictEqual(planned[0].slug, "nova-sd-2");
  assert.strictEqual(planned[0].reused, false);
});

check("replan preserves slugs", () => {
  const location = { city: "San Diego", state: "California" };
  const firstVenues = [
    venue("belly", "Belly Up", "143 S Cedros Ave", 10, "Solana Beach", "CA"),
    venue(
      "tavern",
      "Belly Up Tavern",
      "143 S Cedros Ave",
      2,
      "Solana Beach",
      "CA"
    ),
    venue(
      "hob",
      "House of Blues San Diego",
      "1055 5th Avenue",
      8,
      "San Diego",
      "CA"
    ),
    venue(
      "voodoo",
      "Voodoo Room at the House of Blues San Diego",
      "1055 5th Avenue",
      9,
      "San Diego",
      "CA"
    ),
  ];
  let seq = 0;
  const first = planCanonicalVenues(firstVenues, location, [], [], () => {
    seq += 1;
    return `id-${seq}`;
  });
  const second = planCanonicalVenues(
    firstVenues.map((row) => ({
      ...row,
      upcomingCount: row.upcomingCount + 5,
    })),
    location,
    first.map((cluster) => ({
      id: cluster.id,
      slug: cluster.slug,
      createdAt: "2021-01-01T00:00:00.000Z",
    })),
    first.flatMap((cluster) =>
      cluster.venueIds.map((venueId) => ({
        venueId,
        canonicalVenueId: cluster.id,
      }))
    )
  );
  const before = new Map(first.map((cluster) => [cluster.id, cluster.slug]));
  second.forEach((cluster) => {
    assert.strictEqual(before.get(cluster.id), cluster.slug);
    assert.strictEqual(cluster.reused, true);
  });
  differentClusters(second, "hob", "voodoo");
  sameCluster(second, ["belly", "tavern"]);
});

if (failures > 0) {
  console.error(`${failures} spot check(s) failed`);
  process.exit(1);
}
console.log("all canonical venue spot checks passed");
