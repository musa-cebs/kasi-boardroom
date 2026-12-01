/* Shared Gauteng regions and towns for the Kasi Boardroom landing page and back office.
   Town entries: [name, lat, lon, weight]. Coordinates are approximate town centres.
   Weight is a rough relative size, used ONLY to build sample numbers when GoHighLevel is not connected. */
window.KB = {
  base: { name: 'Johannesburg CBD', lat: -26.2041, lon: 28.0473 },
  regions: [
    { id: 'johannesburg', name: 'Johannesburg', lat: -26.20, lon: 28.00, towns: [
      ['Johannesburg CBD', -26.2041, 28.0473, 10], ['Soweto', -26.2678, 27.8585, 12], ['Sandton', -26.1076, 28.0567, 6],
      ['Randburg', -26.0936, 28.0064, 5], ['Roodepoort', -26.1625, 27.8725, 6], ['Alexandra', -26.1027, 28.0987, 6],
      ['Midrand', -25.9992, 28.1278, 4], ['Diepsloot', -25.9327, 28.0147, 4], ['Lenasia', -26.3167, 27.8333, 4],
      ['Orange Farm', -26.4667, 27.8833, 4], ['Eldorado Park', -26.2967, 27.9333, 3]] },
    { id: 'tshwane', name: 'Tshwane', lat: -25.75, lon: 28.20, towns: [
      ['Pretoria', -25.7479, 28.2293, 10], ['Soshanguve', -25.5253, 28.0942, 8], ['Mamelodi', -25.7069, 28.3592, 8],
      ['Atteridgeville', -25.7653, 28.0836, 5], ['Centurion', -25.8603, 28.1894, 5], ['Ga-Rankuwa', -25.6167, 28.0000, 4],
      ['Mabopane', -25.4986, 28.0983, 4], ['Hammanskraal', -25.4000, 28.2833, 3]] },
    { id: 'ekurhuleni', name: 'Ekurhuleni', lat: -26.20, lon: 28.30, towns: [
      ['Germiston', -26.2178, 28.1672, 6], ['Boksburg', -26.2125, 28.2594, 6], ['Benoni', -26.1885, 28.3207, 6],
      ['Brakpan', -26.2364, 28.3694, 4], ['Springs', -26.2500, 28.4333, 4], ['Kempton Park', -26.1000, 28.2333, 6],
      ['Tembisa', -25.9964, 28.2268, 9], ['Katlehong', -26.3500, 28.1667, 8], ['Vosloorus', -26.3500, 28.2000, 5],
      ['Daveyton', -26.1500, 28.4167, 4], ['Nigel', -26.4333, 28.4667, 2], ['Alberton', -26.2672, 28.1219, 5],
      ['Edenvale', -26.1411, 28.1522, 3]] },
    { id: 'west-rand', name: 'West Rand', lat: -26.20, lon: 27.70, towns: [
      ['Krugersdorp', -26.1000, 27.7667, 6], ['Randfontein', -26.1833, 27.7000, 4], ['Westonaria', -26.3167, 27.6500, 3],
      ['Carletonville', -26.3667, 27.4000, 3], ['Kagiso', -26.1667, 27.7833, 4], ['Fochville', -26.4833, 27.4833, 1.5],
      ['Magaliesburg', -26.0000, 27.5333, 1]] },
    { id: 'sedibeng', name: 'Sedibeng', lat: -26.60, lon: 27.95, towns: [
      ['Vereeniging', -26.6736, 27.9319, 5], ['Vanderbijlpark', -26.7117, 27.8381, 5], ['Sebokeng', -26.5833, 27.8333, 6],
      ['Evaton', -26.5333, 27.9000, 4], ['Meyerton', -26.5667, 28.0167, 2], ['Heidelberg', -26.5000, 28.3500, 2],
      ['Sharpeville', -26.6833, 27.8667, 3], ['Bophelong', -26.6667, 27.8167, 2]] }
  ],
  /* Candidate venues. UNVERIFIED suggestions only: confirm availability, capacity and cost before use.
     A venue sits at its town's pin on the map. Add real venues here (or in the back office). */
  venues: [
    { town: 'Soweto', name: 'Soweto Theatre (Jabulani)', note: 'Candidate. Verify availability and cost.' },
    { town: 'Johannesburg CBD', name: 'Sci-Bono Discovery Centre (Newtown)', note: 'Candidate. Verify availability and cost.' },
    { town: 'Pretoria', name: 'Sammy Marks Conference Centre', note: 'Candidate. Verify availability and cost.' },
    { town: 'Boksburg', name: 'Birchwood Hotel & OR Tambo Conference Centre', note: 'Candidate. Verify availability and cost.' }
  ]
};
