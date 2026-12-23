-- RUN THE CITY · Módulo 1 · Esquema + semilla Utrera
-- Ejecutar en el SQL Editor de Supabase.
-- IMPORTANTE: coordenadas y contenido NO inventados. Todo queda como
-- 'pendiente' hasta que se verifique (traza GPX real + fuentes).

-- (Esta app no usa PostGIS: las rutas están en data/*.json y el recorrido de cada carrera en runs.track_json)

create type content_status as enum ('borrador', 'validado', 'publicado');
create type stop_kind as enum ('poi', 'waypoint');

-- Ciudades (multiciudad desde el día 1)
create table cities (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  name text not null,
  region text,
  country text default 'ES',
  published boolean default false
);

-- Rutas
create table routes (
  id uuid primary key default gen_random_uuid(),
  city_id uuid not null references cities(id) on delete cascade,
  slug text unique not null,
  name text not null,
  experience text,                    -- imprescindibles, historia, etc.
  is_circular boolean default true,
  distance_m integer,                 -- se rellena con la traza GPX real
  est_minutes integer,
  tier text default 'free' check (tier in ('free','premium')),
  status content_status default 'borrador'
);

-- Puntos de interés (con audio)
create table pois (
  id uuid primary key default gen_random_uuid(),
  city_id uuid not null references cities(id) on delete cascade,
  slug text unique not null,
  name text not null,
  geofence_radius_m integer default 40,
  location_verified boolean default false
);

-- Contenido del podcast por POI (guion, fuentes, audio)
create table poi_content (
  id uuid primary key default gen_random_uuid(),
  poi_id uuid not null references pois(id) on delete cascade,
  language text default 'es',
  script text,
  sources jsonb default '[]',         -- [{titulo, url/referencia}]
  audio_url text,
  duration_s integer,
  status content_status default 'borrador',
  unique (poi_id, language)
);

-- Orden de la ruta: POIs (audio) y waypoints (solo navegación)
create table route_stops (
  id uuid primary key default gen_random_uuid(),
  route_id uuid not null references routes(id) on delete cascade,
  seq integer not null,
  kind stop_kind not null,
  poi_id uuid references pois(id),
  label text not null,
  unique (route_id, seq),
  check ((kind = 'poi') = (poi_id is not null))
);

-- Usuarios y carreras
create table profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  created_at timestamptz default now()
);

create table runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  route_id uuid not null references routes(id),
  started_at timestamptz default now(),
  finished_at timestamptz,
  completed boolean default false,
  distance_m integer,
  duration_s integer
);

-- Analítica propia (iniciada, completada, abandono, poi_escuchado...)
create table run_events (
  id bigint generated always as identity primary key,
  run_id uuid references runs(id) on delete cascade,
  user_id uuid references auth.users(id) on delete cascade,
  event text not null,
  payload jsonb default '{}',
  created_at timestamptz default now()
);

-- RLS
alter table cities enable row level security;
alter table routes enable row level security;
alter table pois enable row level security;
alter table poi_content enable row level security;
alter table route_stops enable row level security;
alter table profiles enable row level security;
alter table runs enable row level security;
alter table run_events enable row level security;

create policy "lectura ciudades" on cities for select using (published);
create policy "lectura rutas" on routes for select using (status = 'publicado');
create policy "lectura pois" on pois for select using (true);
create policy "lectura contenido" on poi_content for select using (status = 'publicado');
create policy "lectura paradas" on route_stops for select using (true);
create policy "perfil propio" on profiles for all using (auth.uid() = id);
create policy "runs propios" on runs for all using (auth.uid() = user_id);
create policy "eventos propios" on run_events for all using (auth.uid() = user_id);

-- ============ SEMILLA: UTRERA ============
insert into cities (slug, name, region) values ('utrera', 'Utrera', 'Sevilla');

insert into routes (city_id, slug, name, is_circular)
select id, 'utrera-ruta-piloto', 'Utrera: ruta piloto', true
from cities where slug = 'utrera';

-- POIs propuestos (los que tendrán audio). Coordenadas pendientes.
insert into pois (city_id, slug, name)
select c.id, v.slug, v.name from cities c, (values
  ('plaza-del-altozano',        'Plaza del Altozano'),
  ('iglesia-de-santiago',       'Iglesia de Santiago'),
  ('castillo-de-utrera',        'Castillo de Utrera'),
  ('plaza-enrique-de-la-cuadra','Plaza Enrique de la Cuadra'),
  ('arco-de-la-villa',          'Arco de la Villa'),
  ('nino-perdido',              'Niño Perdido'),
  ('iglesia-de-san-francisco',  'Iglesia de San Francisco'),
  ('ayuntamiento',              'Ayuntamiento'),
  ('santuario-de-consolacion',  'Santuario y convento de Consolación'),
  ('parque-de-consolacion',     'Parque de Consolación')
) as v(slug, name) where c.slug = 'utrera';

-- Contenido en borrador vacío para cada POI
insert into poi_content (poi_id) select id from pois;

-- Orden de la ruta (tu recorrido). seq 1 y 21 = Altozano (circular).
with r as (select id from routes where slug = 'utrera-ruta-piloto'),
s(seq, kind, poi_slug, label) as (values
  (1,  'poi',      'plaza-del-altozano',         'Plaza del Altozano (inicio)'),
  (2,  'poi',      'iglesia-de-santiago',        'Iglesia de Santiago'),
  (3,  'poi',      'castillo-de-utrera',         'Castillo de Utrera'),
  (4,  'poi',      'plaza-enrique-de-la-cuadra', 'Plaza Enrique de la Cuadra'),
  (5,  'waypoint', null,                         'Calle San Fernando'),
  (6,  'poi',      'arco-de-la-villa',           'Arco de la Villa'),
  (7,  'waypoint', null,                         'Escaleras de calle Tetuán'),
  (8,  'waypoint', null,                         'Calle Sor Ángela'),
  (9,  'waypoint', null,                         'Calle Padre Miguel Román'),
  (10, 'waypoint', null,                         'Calle Mota de Santa María'),
  (11, 'waypoint', null,                         'Calle Menéndez Pelayo'),
  (12, 'waypoint', null,                         'Calle La Pala'),
  (13, 'poi',      'nino-perdido',               'Niño Perdido'),
  (14, 'poi',      'iglesia-de-san-francisco',   'Iglesia de San Francisco'),
  (15, 'poi',      'ayuntamiento',               'Ayuntamiento'),
  (16, 'waypoint', null,                         'Calle Álvarez Quintero'),
  (17, 'waypoint', null,                         'Avenida Juan XXIII'),
  (18, 'poi',      'santuario-de-consolacion',   'Paseo de Consolación hasta el convento'),
  (19, 'poi',      'parque-de-consolacion',      'Vuelta por el Parque de Consolación'),
  (20, 'waypoint', null,                         'Calle Cristóbal Colón'),
  (21, 'waypoint', null,                         'Calle Virgen de Consolación'),
  (22, 'poi',      'plaza-del-altozano',         'Plaza del Altozano (final)')
)
insert into route_stops (route_id, seq, kind, poi_id, label)
select r.id, s.seq, s.kind::stop_kind, p.id, s.label
from r, s left join pois p on p.slug = s.poi_slug;
