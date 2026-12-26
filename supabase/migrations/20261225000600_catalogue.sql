-- Launch city, defaults and the service catalogue. Admins edit these rows from the app afterwards.
insert into public.cities (id, name, bounds, graph_file) values
  ('dehradun', 'Dehradun', extensions.st_geogfromtext('POLYGON((77.90 30.22, 78.16 30.22, 78.16 30.44, 77.90 30.44, 77.90 30.22))'), 'dehradun.graph');

insert into public.platform_settings (key, value) values
  ('commission_bps', '1500'), ('offer_seconds', '30'), ('search_radii_m', '[5000, 10000, 20000]');

insert into public.services
  (id, category, need, name, description, helpline, needs_pickup, transports_to, base_paise, per_km_paise, work_seconds, sort_order) values
  ('ambulance', 'emergency', 'Someone is hurt',   'Ambulance',        'Call 108 for an ambulance',                       '108', false, 'provider', 0, 0, 180, 1),
  ('police',    'emergency', 'I feel unsafe',     'Police',           'Call 112 for a crash, theft or threat',           '112', false, null,       0, 0, 600, 2),
  ('fire',      'emergency', 'Fire or trapped',   'Fire and rescue',  'Call 112 for a vehicle fire or someone trapped',  '112', false, null,       0, 0, 900, 3),
  ('fuel',      'roadside',  'Out of fuel',       'Fuel delivery',    'Petrol or diesel brought to you',                 null, true,  null,     7900, 1200, 240, 10),
  ('mechanic',  'roadside',  'Engine trouble',    'Mechanic',         'A mechanic repairs it where you are',             null, false, null,    24900, 1400, 1500, 11),
  ('puncture',  'roadside',  'Flat tyre',         'Tyre repair',      'Puncture repair or spare wheel fitting',          null, false, null,    14900, 1200, 900, 12),
  ('battery',   'roadside',  'Won''t start',      'Battery jump start', 'A jump start or a battery check',               null, false, null,    19900, 1200, 480, 13),
  ('tow',       'roadside',  'Can''t be driven',  'Tow truck',        'Towed to a garage you choose',                    null, false, 'garage', 69900, 3200, 480, 14),
  ('ev',        'roadside',  'EV out of charge',  'Mobile EV charging', 'Enough charge to reach a station',              null, false, null,    29900, 1400, 1500, 15),
  ('lockout',   'roadside',  'Locked out',        'Lockout help',     'Doors opened without damage',                     null, false, null,    24900, 1200, 600, 16);

insert into public.service_items (id, service_id, name, unit, default_price_paise, max_quantity) values
  ('petrol', 'fuel', 'Petrol', 'litre', 9500, 10),
  ('diesel', 'fuel', 'Diesel', 'litre', 9000, 10);
