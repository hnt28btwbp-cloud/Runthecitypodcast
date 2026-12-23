-- RUN THE CITY · Migración 003 (v3): datos de la ruta de Utrera, sin PostGIS
-- Ejecutar DESPUÉS de 001 y 002. El recorrido y las coordenadas de los puntos están en data/utrera-5k.json.

update routes set
  distance_m = 6595,
  distance_km = 5,          -- categoría "5 km"; la distancia real es 6,6 km
  est_minutes = 40,
  status = 'publicado'      -- la app ya puede leer la ruta; los audios siguen en borrador
where slug = 'utrera-ruta-piloto';

-- POIs nuevos que no estaban en la semilla
insert into pois (city_id, slug, name) select id, 'santa-maria-de-la-mesa', 'Iglesia de Santa María de la Mesa' from cities where slug='utrera' on conflict (slug) do nothing;
insert into pois (city_id, slug, name) select id, 'barrio-judio', 'Barrio Judío de Utrera' from cities where slug='utrera' on conflict (slug) do nothing;
insert into poi_content (poi_id) select p.id from pois p
  where p.slug in ('santa-maria-de-la-mesa','barrio-judio')
  and not exists (select 1 from poi_content c where c.poi_id = p.id);

-- Radios de aviso (castillo y Santiago están a ~52 m: radio 25 m para que no se solapen)
update pois set geofence_radius_m = 25, location_verified = true where slug in ('castillo-de-utrera', 'iglesia-de-santiago');
update pois set geofence_radius_m = 30, location_verified = true
  where slug in ('santa-maria-de-la-mesa', 'arco-de-la-villa', 'santuario-de-consolacion', 'ayuntamiento', 'barrio-judio');
