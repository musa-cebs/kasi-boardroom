/* Countries, provinces/districts and phone rules for Kasi Boardroom.
   Used by the landing page form, the /chat/ form (browser) and the WhatsApp bot and inbox (Node).
   South Africa keeps its original plain province names (Gauteng, Limpopo...) so existing records stay valid.
   Every other country's region is saved as "Region, Country" (for example "Harare, Zimbabwe"). */
(function (root) {
  function slug(s) { return String(s).toLowerCase().replace(/ /g, '-').replace(/[^a-z0-9-]/g, ''); }

  var LIST = [
    { cc: 'za', name: 'South Africa', dial: '27', nat: [9], label: 'province', ph: '082 000 0000',
      regions: ['Gauteng', 'Western Cape', 'KwaZulu-Natal', 'Eastern Cape', 'Free State', 'North West', 'Mpumalanga', 'Limpopo', 'Northern Cape'] },
    { cc: 'mz', name: 'Mozambique', dial: '258', nat: [9], label: 'province', ph: '84 123 4567',
      regions: ['Cabo Delgado', 'Gaza', 'Inhambane', 'Manica', 'Maputo City', 'Maputo Province', 'Nampula', 'Niassa', 'Sofala', 'Tete', 'Zambezia'] },
    { cc: 'zw', name: 'Zimbabwe', dial: '263', nat: [9], label: 'province', ph: '077 123 4567',
      regions: ['Bulawayo', 'Harare', 'Manicaland', 'Mashonaland Central', 'Mashonaland East', 'Mashonaland West', 'Masvingo', 'Matabeleland North', 'Matabeleland South', 'Midlands'] },
    { cc: 'ls', name: 'Lesotho', dial: '266', nat: [8], label: 'district', ph: '5812 3456',
      regions: ['Berea', 'Butha-Buthe', 'Leribe', 'Mafeteng', 'Maseru', "Mohale's Hoek", 'Mokhotlong', "Qacha's Nek", 'Quthing', 'Thaba-Tseka'] },
    { cc: 'sz', name: 'Eswatini (Swaziland)', short: 'Eswatini', dial: '268', nat: [8], label: 'region', ph: '7612 3456',
      regions: ['Hhohho', 'Lubombo', 'Manzini', 'Shiselweni'] },
    { cc: 'bw', name: 'Botswana', dial: '267', nat: [7, 8], label: 'district', ph: '71 234 567',
      regions: ['Central', 'Chobe', 'Ghanzi', 'Kgalagadi', 'Kgatleng', 'Kweneng', 'North-East', 'North-West', 'South-East', 'Southern'] }
  ];

  var BY = {}, REGION_BY_ID = {}, SLUG_TO_DISPLAY = {};
  LIST.forEach(function (c) {
    BY[c.cc] = c;
    c.regionList = c.regions.map(function (r) {
      var display = c.cc === 'za' ? r : r + ', ' + (c.short || c.name);
      var id = c.cc === 'za' ? slug(r) : c.cc + '-' + slug(r);
      REGION_BY_ID[id] = { id: id, name: r, display: display, cc: c.cc };
      SLUG_TO_DISPLAY[slug(display)] = display;
      return [id, r];
    });
  });

  function normalizePhone(raw, cc) {
    var s = String(raw || '').trim();
    var intl = /^\+/.test(s) || /^00/.test(s);
    var d = s.replace(/\D/g, '');
    if (/^00/.test(s)) d = d.replace(/^00/, '');
    if (intl) return d.length >= 10 && d.length <= 13 ? d : '';
    var c = BY[cc] || BY.za;
    if (d.indexOf(c.dial) === 0 && c.nat.indexOf(d.length - c.dial.length) > -1) return d; // typed with the country code, no +
    if (d.charAt(0) === '0') d = d.slice(1);
    return c.nat.indexOf(d.length) > -1 ? c.dial + d : '';
  }

  function countryOfPhone(digits) {
    var d = String(digits || '').replace(/\D/g, '');
    for (var i = 0; i < LIST.length; i++) if (d.indexOf(LIST[i].dial) === 0) return LIST[i].cc;
    return '';
  }

  var api = {
    list: LIST,
    get: function (cc) { return BY[cc] || null; },
    regionsFor: function (cc) { return (BY[cc] || BY.za).regionList; },
    displayFor: function (id) { return REGION_BY_ID[id] ? REGION_BY_ID[id].display : ''; },
    countryOfRegion: function (id) { return REGION_BY_ID[id] ? REGION_BY_ID[id].cc : ''; },
    slugToDisplay: SLUG_TO_DISPLAY,      // tag slug (without kb-region-) -> display name, non-SA and SA
    normalizePhone: normalizePhone,
    countryOfPhone: countryOfPhone
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.KBC = api;
})(typeof window !== 'undefined' ? window : this);
