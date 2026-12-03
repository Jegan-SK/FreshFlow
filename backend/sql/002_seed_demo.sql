-- Idempotent seed script for FreshFlow clean demo / production baseline.
-- Contains ONLY reference measurement units, the demo business, and a clean starter product.
-- No automated test fixtures, no transactional stock data, and no user credentials.

INSERT INTO public.measurement_units (code, display_name, dimension, decimal_places, is_active)
VALUES
    ('bag', 'Bag', 'package', 0, TRUE),
    ('bottle', 'Bottle', 'package', 0, TRUE),
    ('box', 'Box', 'package', 0, TRUE),
    ('carton', 'Carton', 'package', 0, TRUE),
    ('crate', 'Crate', 'package', 0, TRUE),
    ('g', 'Gram', 'mass', 0, TRUE),
    ('kg', 'Kilogram', 'mass', 3, TRUE),
    ('litre', 'Litre', 'volume', 3, TRUE),
    ('ml', 'Millilitre', 'volume', 0, TRUE),
    ('packet', 'Packet', 'package', 0, TRUE),
    ('piece', 'Piece', 'count', 0, TRUE),
    ('sack', 'Sack', 'package', 0, TRUE)
ON CONFLICT (code) DO NOTHING;

-- Matches DEMO_BUSINESS_ID in backend/.env.example
INSERT INTO public.businesses (id, name, timezone, currency_code, default_expiry_warning_days)
VALUES (
    'f05c5653-873d-4a3d-bd3d-7b931c7a97ca',
    'FreshFlow Demo Store',
    'Asia/Kolkata',
    'INR',
    7
)
ON CONFLICT (id) DO NOTHING;

-- Clean starter demo product (no test fixtures)
INSERT INTO public.products (
    id,
    business_id,
    name,
    category,
    base_unit_code,
    tracks_expiry,
    default_shelf_life_days,
    expiry_warning_days,
    status
)
VALUES (
    '68da2e0a-38c6-4882-a044-e244a9f4bdc6',
    'f05c5653-873d-4a3d-bd3d-7b931c7a97ca',
    'Tomatoes',
    'Vegetables',
    'kg',
    TRUE,
    5,
    2,
    'active'
)
ON CONFLICT (id) DO NOTHING;
