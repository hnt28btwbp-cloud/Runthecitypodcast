-- RUN THE CITY · Migración 005: ciudad Gran Canaria (Maspalomas), ruta provisional
-- Ejecutar DESPUÉS de 004.
insert into cities (slug, name, region, published) values ('gran-canaria', 'Gran Canaria', 'Maspalomas', true)
  on conflict (slug) do nothing;
insert into routes (city_id, slug, name, is_circular, status)
  select id, 'maspalomas-ruta-piloto', 'Maspalomas: ruta provisional', true, 'publicado' from cities where slug = 'gran-canaria'
  on conflict (slug) do nothing;
