--
-- PostgreSQL database dump
--

-- Dumped from database version 19.0
-- Dumped by pg_dump version 19.0

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: pgcrypto; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;


--
-- Name: EXTENSION pgcrypto; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION pgcrypto IS 'cryptographic functions';


--
-- Name: ft_guard_confirmed_goods_receipt(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ft_guard_confirmed_goods_receipt() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    IF OLD.status IN ('confirmed', 'cancelled') THEN
        RAISE EXCEPTION 'Confirmed or cancelled goods receipts are immutable';
    END IF;
    IF TG_OP = 'DELETE' AND OLD.status <> 'draft' THEN
        RAISE EXCEPTION 'Only draft goods receipts may be deleted';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;


--
-- Name: ft_guard_goods_receipt_item_mutation(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ft_guard_goods_receipt_item_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_old_status VARCHAR(16);
    v_new_status VARCHAR(16);
BEGIN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
        SELECT status INTO v_old_status FROM goods_receipts WHERE id = OLD.goods_receipt_id;
        IF v_old_status IS DISTINCT FROM 'draft' THEN
            RAISE EXCEPTION 'Receipt items cannot be changed after their receipt is closed';
        END IF;
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        SELECT status INTO v_new_status FROM goods_receipts WHERE id = NEW.goods_receipt_id;
        IF v_new_status IS DISTINCT FROM 'draft' THEN
            RAISE EXCEPTION 'Receipt items can only be inserted into a draft goods receipt';
        END IF;
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;


--
-- Name: ft_guard_product_archive(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ft_guard_product_archive() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_total_on_hand NUMERIC(12,3);
BEGIN
    IF NEW.status = 'archived' AND OLD.status <> 'archived' THEN
        SELECT COALESCE(SUM(bb.on_hand_quantity), 0)
          INTO v_total_on_hand
          FROM batches b
          JOIN batch_balances bb ON bb.batch_id = b.id
         WHERE b.product_id = OLD.id AND b.business_id = OLD.business_id;
        IF v_total_on_hand <> 0 THEN
            RAISE EXCEPTION 'Product cannot be archived while on-hand stock remains';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;


--
-- Name: ft_normalize_batch_expiry(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ft_normalize_batch_expiry() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_timezone TEXT;
    v_tracks_expiry BOOLEAN;
    v_origin_type VARCHAR(24);
    v_origin_at TIMESTAMPTZ;
BEGIN
    SELECT b.timezone, p.tracks_expiry
      INTO v_timezone, v_tracks_expiry
      FROM businesses b
      JOIN products p ON p.business_id = b.id
     WHERE b.id = NEW.business_id AND p.id = NEW.product_id;

    IF v_timezone IS NULL THEN
        RAISE EXCEPTION 'Unknown business/product for batch';
    END IF;

    SELECT movement_type, transaction_at INTO v_origin_type, v_origin_at
      FROM stock_movements
     WHERE id = NEW.origin_movement_id
       AND business_id = NEW.business_id
       AND product_id = NEW.product_id;
    IF v_origin_type IS NULL THEN
        RAISE EXCEPTION 'Batch must reference an existing origin movement';
    END IF;
    IF (NEW.origin_type = 'purchase' AND v_origin_type <> 'receipt')
       OR (NEW.origin_type = 'opening' AND v_origin_type <> 'opening_stock')
       OR (NEW.origin_type = 'found' AND v_origin_type <> 'found_stock') THEN
        RAISE EXCEPTION 'Batch origin_type does not match its origin movement';
    END IF;

    IF v_tracks_expiry = FALSE AND NEW.expiry_precision <> 'not_tracked' THEN
        RAISE EXCEPTION 'Product does not track expiry; batch must use not_tracked';
    ELSIF v_tracks_expiry = TRUE AND NEW.expiry_precision = 'not_tracked' THEN
        RAISE EXCEPTION 'Product tracks expiry; not_tracked is not valid for this batch';
    END IF;

    IF NEW.expiry_precision = 'date' THEN
        NEW.expires_at := (((NEW.expiry_date + 1)::timestamp) AT TIME ZONE v_timezone)
                          - INTERVAL '1 microsecond';
    ELSIF NEW.expiry_precision IN ('unknown', 'not_tracked') THEN
        NEW.expiry_date := NULL;
        NEW.expires_at := NULL;
        NEW.expiry_is_estimated := FALSE;
    ELSIF NEW.expiry_precision = 'datetime' THEN
        IF NEW.expires_at IS NULL THEN
            RAISE EXCEPTION 'Exact expires_at is required for datetime expiry';
        END IF;
        NEW.expiry_date := NULL;
    END IF;

    IF v_origin_type = 'receipt' AND NEW.expires_at IS NOT NULL AND NEW.expires_at < v_origin_at THEN
        RAISE EXCEPTION 'Expiry cannot precede the normal receipt time';
    END IF;

    RETURN NEW;
END;
$$;


--
-- Name: ft_normalize_goods_receipt_time(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ft_normalize_goods_receipt_time() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_timezone TEXT;
BEGIN
    SELECT timezone INTO v_timezone FROM businesses WHERE id = NEW.business_id;
    IF v_timezone IS NULL THEN
        RAISE EXCEPTION 'Unknown business or timezone for goods receipt';
    END IF;
    IF NEW.event_time_precision = 'date_only' THEN
        NEW.received_at := NEW.received_date::timestamp AT TIME ZONE v_timezone;
    ELSIF NEW.event_time_precision = 'exact' THEN
        IF NEW.received_at IS NULL THEN
            RAISE EXCEPTION 'Exact received_at is required';
        END IF;
        IF (NEW.received_at AT TIME ZONE v_timezone)::date <> NEW.received_date THEN
            RAISE EXCEPTION 'received_at must fall on received_date in business timezone %', v_timezone;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;


--
-- Name: ft_normalize_movement_time(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ft_normalize_movement_time() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_timezone TEXT;
    v_local_midnight TIMESTAMP;
BEGIN
    SELECT timezone INTO v_timezone FROM businesses WHERE id = NEW.business_id;
    IF v_timezone IS NULL THEN
        RAISE EXCEPTION 'Unknown business or timezone for movement';
    END IF;

    IF NEW.event_time_precision = 'date_only' THEN
        IF NEW.movement_type IN ('receipt', 'opening_stock', 'found_stock') THEN
            v_local_midnight := NEW.transaction_date::timestamp;
            NEW.transaction_at := v_local_midnight AT TIME ZONE v_timezone;
        ELSIF NEW.movement_type IN ('usage', 'waste') THEN
            v_local_midnight := (NEW.transaction_date + 1)::timestamp;
            NEW.transaction_at := (v_local_midnight AT TIME ZONE v_timezone) - INTERVAL '1 microsecond';
        ELSE
            RAISE EXCEPTION 'Date-only precision is not allowed for movement type %', NEW.movement_type;
        END IF;
    ELSE
        IF NEW.transaction_at IS NULL THEN
            RAISE EXCEPTION 'Exact event time is required';
        END IF;
        IF (NEW.transaction_at AT TIME ZONE v_timezone)::date <> NEW.transaction_date THEN
            RAISE EXCEPTION 'transaction_at must fall on transaction_date in business timezone %', v_timezone;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;


--
-- Name: ft_prevent_product_base_unit_change(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ft_prevent_product_base_unit_change() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    IF NEW.base_unit_code <> OLD.base_unit_code
       AND EXISTS (SELECT 1 FROM batches WHERE product_id = OLD.id) THEN
        RAISE EXCEPTION 'Product base unit cannot change after its first batch';
    END IF;
    IF NEW.tracks_expiry <> OLD.tracks_expiry
       AND EXISTS (SELECT 1 FROM batches WHERE product_id = OLD.id) THEN
        RAISE EXCEPTION 'Expiry tracking cannot change after the first batch without a controlled migration';
    END IF;
    RETURN NEW;
END;
$$;


--
-- Name: ft_protect_allocation_quantity_ledger(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ft_protect_allocation_quantity_ledger() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Movement allocations cannot be deleted';
    END IF;
    IF NEW.business_id IS DISTINCT FROM OLD.business_id
       OR NEW.movement_id IS DISTINCT FROM OLD.movement_id
       OR NEW.product_id IS DISTINCT FROM OLD.product_id
       OR NEW.batch_id IS DISTINCT FROM OLD.batch_id
       OR NEW.quantity_delta IS DISTINCT FROM OLD.quantity_delta
       OR NEW.allocation_method IS DISTINCT FROM OLD.allocation_method
       OR NEW.reverses_allocation_id IS DISTINCT FROM OLD.reverses_allocation_id THEN
        RAISE EXCEPTION 'Allocation quantity and batch links are immutable; create a new movement instead';
    END IF;
    RETURN NEW;
END;
$$;


--
-- Name: ft_reconcile_batch_cost(uuid, uuid, numeric, character varying, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ft_reconcile_batch_cost(p_business_id uuid, p_batch_id uuid, p_cost_per_base_unit numeric, p_new_cost_status character varying, p_actor_user_id uuid) RETURNS integer
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_old_cost NUMERIC(14,4);
    v_old_status VARCHAR(16);
    v_updated_count INTEGER;
    v_actor_role VARCHAR(16);
BEGIN
    IF p_cost_per_base_unit IS NULL OR p_cost_per_base_unit < 0 THEN
        RAISE EXCEPTION 'Cost per base unit must be zero or greater';
    END IF;
    IF p_new_cost_status NOT IN ('provisional', 'confirmed') THEN
        RAISE EXCEPTION 'New cost status must be provisional or confirmed';
    END IF;

    SELECT role INTO v_actor_role
      FROM business_members
     WHERE business_id = p_business_id
       AND user_id = p_actor_user_id
       AND status = 'active';
    IF v_actor_role IS DISTINCT FROM 'owner' THEN
        RAISE EXCEPTION 'Only an active business owner may reconcile batch cost';
    END IF;

    SELECT purchase_cost_per_base_unit, cost_status
      INTO v_old_cost, v_old_status
      FROM batches
     WHERE id = p_batch_id AND business_id = p_business_id
     FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Batch not found for this business';
    END IF;
    IF v_old_status = 'confirmed' THEN
        RAISE EXCEPTION 'Confirmed batch cost is locked; use a separately audited cost correction workflow';
    END IF;

    UPDATE batches
       SET purchase_cost_per_base_unit = p_cost_per_base_unit,
           cost_status = p_new_cost_status
     WHERE id = p_batch_id AND business_id = p_business_id;

    UPDATE movement_allocations ma
       SET unit_cost_snapshot = p_cost_per_base_unit,
           cost_amount_snapshot = ROUND(ABS(ma.quantity_delta) * p_cost_per_base_unit, 2),
           cost_status = p_new_cost_status,
           cost_reconciled_at = CASE WHEN p_new_cost_status = 'confirmed' THEN now() ELSE NULL END,
           cost_reconciled_by_user_id = p_actor_user_id
      FROM stock_movements sm
     WHERE ma.movement_id = sm.id
       AND ma.batch_id = p_batch_id
       AND sm.movement_type = 'waste'
       AND ma.cost_status IN ('unknown', 'provisional');
    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    INSERT INTO audit_logs (
        business_id, actor_user_id, action, entity_type, entity_id, old_values, new_values
    ) VALUES (
        p_business_id,
        p_actor_user_id,
        'batch_cost_reconciled',
        'batch',
        p_batch_id,
        jsonb_build_object('purchase_cost_per_base_unit', v_old_cost, 'cost_status', v_old_status),
        jsonb_build_object(
            'purchase_cost_per_base_unit', p_cost_per_base_unit,
            'cost_status', p_new_cost_status,
            'waste_allocations_updated', v_updated_count
        )
    );

    RETURN v_updated_count;
END;
$$;


--
-- Name: ft_reject_audit_log_mutation(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ft_reject_audit_log_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    RAISE EXCEPTION 'Audit logs are append-only';
END;
$$;


--
-- Name: ft_reject_stock_movement_mutation(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ft_reject_stock_movement_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    RAISE EXCEPTION 'Stock movements are append-only; create a reversal or adjustment instead';
END;
$$;


--
-- Name: ft_validate_allocation_direction(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ft_validate_allocation_direction() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_movement_type VARCHAR(24);
    v_original_delta NUMERIC(12,3);
    v_original_movement_type VARCHAR(24);
    v_original_movement_id UUID;
    v_header_reverses_movement_id UUID;
    v_already_reversed NUMERIC(12,3);
BEGIN
    SELECT movement_type, reverses_movement_id
      INTO v_movement_type, v_header_reverses_movement_id
      FROM stock_movements
     WHERE id = NEW.movement_id
       AND business_id = NEW.business_id
       AND product_id = NEW.product_id;
    IF v_movement_type IS NULL THEN
        RAISE EXCEPTION 'Allocation movement does not exist';
    END IF;

    IF v_movement_type IN ('receipt', 'opening_stock', 'found_stock') AND NEW.quantity_delta <= 0 THEN
        RAISE EXCEPTION 'Receipt/opening/found allocations must add stock';
    ELSIF v_movement_type IN ('usage', 'waste') AND NEW.quantity_delta >= 0 THEN
        RAISE EXCEPTION 'Usage/waste allocations must deduct stock';
    ELSIF v_movement_type = 'reversal' THEN
        IF NEW.reverses_allocation_id IS NULL THEN
            RAISE EXCEPTION 'A reversal allocation must reference the original allocation';
        END IF;
        SELECT ma.quantity_delta, sm.movement_type, ma.movement_id
          INTO v_original_delta, v_original_movement_type, v_original_movement_id
          FROM movement_allocations ma
          JOIN stock_movements sm ON sm.id = ma.movement_id
         WHERE ma.id = NEW.reverses_allocation_id
           AND ma.business_id = NEW.business_id
           AND ma.product_id = NEW.product_id
           AND ma.batch_id = NEW.batch_id;
        IF v_original_delta IS NULL OR SIGN(NEW.quantity_delta) = SIGN(v_original_delta) THEN
            RAISE EXCEPTION 'Reversal allocation must have the opposite sign of its original allocation';
        END IF;
        IF v_original_movement_type = 'reversal' THEN
            RAISE EXCEPTION 'A reversal cannot itself be reversed; record a new adjustment instead';
        END IF;
        IF v_original_movement_id IS DISTINCT FROM v_header_reverses_movement_id THEN
            RAISE EXCEPTION 'Reversal allocation must reference an allocation from the movement being reversed';
        END IF;
        SELECT COALESCE(SUM(ABS(quantity_delta)), 0)
          INTO v_already_reversed
          FROM movement_allocations
         WHERE reverses_allocation_id = NEW.reverses_allocation_id;
        IF v_already_reversed + ABS(NEW.quantity_delta) > ABS(v_original_delta) THEN
            RAISE EXCEPTION 'Reversal quantity exceeds the unreversed original allocation';
        END IF;
    ELSIF v_movement_type <> 'reversal' AND NEW.reverses_allocation_id IS NOT NULL THEN
        RAISE EXCEPTION 'Only reversal movements may reference a reversed allocation';
    END IF;

    RETURN NEW;
END;
$$;


--
-- Name: ft_validate_base_quantity_precision(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ft_validate_base_quantity_precision() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_unit_code VARCHAR(16);
    v_precision SMALLINT;
    v_quantity NUMERIC;
BEGIN
    IF TG_TABLE_NAME = 'stock_movements' THEN
        SELECT p.base_unit_code INTO v_unit_code
          FROM products p
         WHERE p.id = NEW.product_id AND p.business_id = NEW.business_id;
        v_precision := (SELECT decimal_places FROM measurement_units WHERE code = v_unit_code);
        v_quantity := NEW.base_quantity;
    ELSIF TG_TABLE_NAME = 'goods_receipt_items' THEN
        SELECT p.base_unit_code INTO v_unit_code
          FROM products p
         WHERE p.id = NEW.product_id AND p.business_id = NEW.business_id;
        v_precision := (SELECT decimal_places FROM measurement_units WHERE code = v_unit_code);
        v_quantity := NEW.base_quantity;
    ELSE
        SELECT p.base_unit_code INTO v_unit_code
          FROM products p
         WHERE p.id = NEW.product_id AND p.business_id = NEW.business_id;
        v_precision := (SELECT decimal_places FROM measurement_units WHERE code = v_unit_code);
        v_quantity := ABS(NEW.quantity_delta);
    END IF;
    IF v_precision IS NULL THEN
        RAISE EXCEPTION 'Could not determine base-unit precision for product';
    END IF;
    IF v_quantity <> ROUND(v_quantity, v_precision) THEN
        RAISE EXCEPTION 'Base quantity % exceeds allowed precision for unit %', v_quantity, v_unit_code;
    END IF;
    RETURN NEW;
END;
$$;


--
-- Name: ft_validate_goods_receipt_confirmation(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ft_validate_goods_receipt_confirmation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_item_count INTEGER;
    v_uncreated_count INTEGER;
    v_unlinked_count INTEGER;
    v_incomplete_count INTEGER;
BEGIN
    IF OLD.status = 'draft' AND NEW.status = 'confirmed' THEN
        SELECT COUNT(*), COUNT(*) FILTER (
            WHERE created_movement_id IS NULL OR created_batch_id IS NULL
        )
        INTO v_item_count, v_uncreated_count
        FROM goods_receipt_items
        WHERE goods_receipt_id = NEW.id;

        IF v_item_count = 0 THEN
            RAISE EXCEPTION 'Cannot confirm an empty goods receipt';
        END IF;
        IF v_uncreated_count > 0 THEN
            RAISE EXCEPTION 'Every receipt line must create a movement and batch before confirmation';
        END IF;
        SELECT COUNT(*) INTO v_unlinked_count
          FROM goods_receipt_items gri
          JOIN stock_movements sm ON sm.id = gri.created_movement_id
         WHERE gri.goods_receipt_id = NEW.id
           AND (sm.goods_receipt_id IS DISTINCT FROM NEW.id OR sm.movement_type <> 'receipt');
        IF v_unlinked_count > 0 THEN
            RAISE EXCEPTION 'Receipt lines must link to receipt movements belonging to this goods receipt';
        END IF;
        SELECT COUNT(*) INTO v_incomplete_count
          FROM goods_receipt_items gri
          JOIN stock_movements sm ON sm.id = gri.created_movement_id
          JOIN batches b ON b.id = gri.created_batch_id
         WHERE gri.goods_receipt_id = NEW.id
           AND (b.origin_movement_id IS DISTINCT FROM sm.id
                OR sm.base_quantity <> gri.base_quantity
                OR NOT EXISTS (SELECT 1 FROM batch_balances bb
                                WHERE bb.batch_id = b.id
                                  AND bb.on_hand_quantity = gri.base_quantity)
                OR COALESCE((SELECT SUM(ma.quantity_delta)
                               FROM movement_allocations ma
                              WHERE ma.movement_id = sm.id AND ma.batch_id = b.id), 0) <> gri.base_quantity);
        IF v_incomplete_count > 0 THEN
            RAISE EXCEPTION 'Every receipt line must have a matching batch, positive ledger allocation, and balance cache';
        END IF;
        IF NEW.confirmed_at IS NULL OR NEW.confirmed_by_user_id IS NULL THEN
            RAISE EXCEPTION 'Confirmation timestamp and user are required';
        END IF;
    ELSIF OLD.status = 'draft' AND NEW.status = 'cancelled' THEN
        NULL;
    ELSIF OLD.status <> NEW.status THEN
        RAISE EXCEPTION 'Only draft receipts may transition to confirmed or cancelled';
    END IF;
    RETURN NEW;
END;
$$;


--
-- Name: ft_validate_input_unit_precision(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ft_validate_input_unit_precision() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_precision SMALLINT;
BEGIN
    SELECT decimal_places INTO v_precision
      FROM measurement_units
     WHERE code = NEW.input_unit_code AND is_active = TRUE;
    IF v_precision IS NULL THEN
        RAISE EXCEPTION 'Unknown or inactive input unit: %', NEW.input_unit_code;
    END IF;
    IF NEW.input_quantity <> ROUND(NEW.input_quantity, v_precision) THEN
        RAISE EXCEPTION 'Quantity % exceeds the allowed decimal precision for unit %',
            NEW.input_quantity, NEW.input_unit_code;
    END IF;
    RETURN NEW;
END;
$$;


--
-- Name: ft_validate_product_movement_status(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ft_validate_product_movement_status() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_status VARCHAR(16);
BEGIN
    SELECT status INTO v_status
      FROM products
     WHERE id = NEW.product_id AND business_id = NEW.business_id;
    IF v_status IS NULL THEN
        RAISE EXCEPTION 'Product does not exist in this business';
    END IF;
    IF v_status = 'archived' THEN
        RAISE EXCEPTION 'Archived products cannot receive new stock movements';
    END IF;
    IF v_status = 'discontinued'
       AND NEW.movement_type IN ('receipt', 'opening_stock', 'found_stock') THEN
        RAISE EXCEPTION 'Discontinued products cannot receive new stock';
    END IF;
    RETURN NEW;
END;
$$;


--
-- Name: ft_validate_receipt_item_expiry(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ft_validate_receipt_item_expiry() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_tracks_expiry BOOLEAN;
BEGIN
    SELECT tracks_expiry INTO v_tracks_expiry
      FROM products
     WHERE id = NEW.product_id AND business_id = NEW.business_id;
    IF v_tracks_expiry IS NULL THEN
        RAISE EXCEPTION 'Unknown product for receipt line';
    END IF;
    IF v_tracks_expiry = FALSE AND NEW.expiry_precision <> 'not_tracked' THEN
        RAISE EXCEPTION 'Product does not track expiry; receipt line must use not_tracked';
    ELSIF v_tracks_expiry = TRUE AND NEW.expiry_precision = 'not_tracked' THEN
        RAISE EXCEPTION 'Product tracks expiry; not_tracked is invalid for this receipt line';
    END IF;
    RETURN NEW;
END;
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: audit_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    actor_user_id uuid,
    action character varying(64) NOT NULL,
    entity_type character varying(64) NOT NULL,
    entity_id uuid NOT NULL,
    old_values jsonb,
    new_values jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: batch_balances; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.batch_balances (
    batch_id uuid NOT NULL,
    business_id uuid NOT NULL,
    on_hand_quantity numeric(12,3) DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    last_reconciled_at timestamp with time zone,
    CONSTRAINT batch_balances_on_hand_quantity_check CHECK ((on_hand_quantity >= (0)::numeric))
);


--
-- Name: TABLE batch_balances; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.batch_balances IS 'Cached current on-hand quantities. The movement allocation ledger is authoritative.';


--
-- Name: batches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.batches (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    product_id uuid NOT NULL,
    origin_movement_id uuid NOT NULL,
    origin_type character varying(16) NOT NULL,
    batch_code character varying(100),
    expiry_precision character varying(16) NOT NULL,
    expiry_date date,
    expires_at timestamp with time zone,
    expiry_is_estimated boolean DEFAULT false NOT NULL,
    purchase_cost_per_base_unit numeric(14,4),
    cost_status character varying(16) DEFAULT 'unknown'::character varying NOT NULL,
    supplier_name character varying(180),
    storage_location_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT batches_cost_ck CHECK (((((cost_status)::text = 'unknown'::text) AND (purchase_cost_per_base_unit IS NULL)) OR (((cost_status)::text = ANY ((ARRAY['provisional'::character varying, 'confirmed'::character varying])::text[])) AND (purchase_cost_per_base_unit IS NOT NULL) AND (purchase_cost_per_base_unit >= (0)::numeric)))),
    CONSTRAINT batches_cost_status_check CHECK (((cost_status)::text = ANY ((ARRAY['unknown'::character varying, 'provisional'::character varying, 'confirmed'::character varying])::text[]))),
    CONSTRAINT batches_expiry_fields_ck CHECK (((((expiry_precision)::text = 'date'::text) AND (expiry_date IS NOT NULL) AND (expires_at IS NOT NULL)) OR (((expiry_precision)::text = 'datetime'::text) AND (expiry_date IS NULL) AND (expires_at IS NOT NULL)) OR (((expiry_precision)::text = ANY ((ARRAY['unknown'::character varying, 'not_tracked'::character varying])::text[])) AND (expiry_date IS NULL) AND (expires_at IS NULL)))),
    CONSTRAINT batches_expiry_precision_check CHECK (((expiry_precision)::text = ANY ((ARRAY['date'::character varying, 'datetime'::character varying, 'unknown'::character varying, 'not_tracked'::character varying])::text[]))),
    CONSTRAINT batches_origin_type_check CHECK (((origin_type)::text = ANY ((ARRAY['purchase'::character varying, 'opening'::character varying, 'found'::character varying])::text[])))
);


--
-- Name: business_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.business_members (
    business_id uuid NOT NULL,
    user_id uuid NOT NULL,
    role character varying(16) NOT NULL,
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    joined_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT business_members_role_check CHECK (((role)::text = ANY ((ARRAY['owner'::character varying, 'staff'::character varying])::text[]))),
    CONSTRAINT business_members_status_check CHECK (((status)::text = ANY ((ARRAY['active'::character varying, 'inactive'::character varying])::text[])))
);


--
-- Name: businesses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.businesses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(180) NOT NULL,
    timezone character varying(64) DEFAULT 'Asia/Kolkata'::character varying NOT NULL,
    currency_code character(3) DEFAULT 'INR'::bpchar NOT NULL,
    default_expiry_warning_days smallint DEFAULT 7 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT businesses_default_expiry_warning_days_check CHECK (((default_expiry_warning_days >= 0) AND (default_expiry_warning_days <= 365)))
);


--
-- Name: goods_receipt_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.goods_receipt_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    goods_receipt_id uuid NOT NULL,
    line_number integer NOT NULL,
    product_id uuid NOT NULL,
    input_quantity numeric(12,3) NOT NULL,
    input_unit_code character varying(16) NOT NULL,
    conversion_factor_snapshot numeric(10,4) NOT NULL,
    base_quantity numeric(12,3) NOT NULL,
    batch_code character varying(100),
    expiry_precision character varying(16) NOT NULL,
    expiry_date date,
    expires_at timestamp with time zone,
    expiry_is_estimated boolean DEFAULT false NOT NULL,
    input_unit_cost numeric(14,4),
    cost_per_base_unit numeric(14,4),
    cost_status character varying(16) DEFAULT 'unknown'::character varying NOT NULL,
    storage_location_id uuid,
    created_movement_id uuid,
    created_batch_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT goods_receipt_items_base_quantity_check CHECK ((base_quantity > (0)::numeric)),
    CONSTRAINT goods_receipt_items_conversion_ck CHECK ((base_quantity = round((input_quantity * conversion_factor_snapshot), 3))),
    CONSTRAINT goods_receipt_items_conversion_factor_snapshot_check CHECK ((conversion_factor_snapshot > (0)::numeric)),
    CONSTRAINT goods_receipt_items_cost_ck CHECK (((((cost_status)::text = 'unknown'::text) AND (input_unit_cost IS NULL) AND (cost_per_base_unit IS NULL)) OR (((cost_status)::text = ANY ((ARRAY['provisional'::character varying, 'confirmed'::character varying])::text[])) AND (input_unit_cost IS NOT NULL) AND (input_unit_cost >= (0)::numeric) AND (cost_per_base_unit IS NOT NULL) AND (cost_per_base_unit >= (0)::numeric)))),
    CONSTRAINT goods_receipt_items_cost_status_check CHECK (((cost_status)::text = ANY ((ARRAY['unknown'::character varying, 'provisional'::character varying, 'confirmed'::character varying])::text[]))),
    CONSTRAINT goods_receipt_items_expiry_ck CHECK (((((expiry_precision)::text = 'date'::text) AND (expiry_date IS NOT NULL) AND (expires_at IS NULL)) OR (((expiry_precision)::text = 'datetime'::text) AND (expiry_date IS NULL) AND (expires_at IS NOT NULL)) OR (((expiry_precision)::text = ANY ((ARRAY['unknown'::character varying, 'not_tracked'::character varying])::text[])) AND (expiry_date IS NULL) AND (expires_at IS NULL)))),
    CONSTRAINT goods_receipt_items_expiry_precision_check CHECK (((expiry_precision)::text = ANY ((ARRAY['date'::character varying, 'datetime'::character varying, 'unknown'::character varying, 'not_tracked'::character varying])::text[]))),
    CONSTRAINT goods_receipt_items_input_quantity_check CHECK ((input_quantity > (0)::numeric)),
    CONSTRAINT goods_receipt_items_line_number_check CHECK ((line_number > 0))
);


--
-- Name: TABLE goods_receipt_items; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.goods_receipt_items IS 'Draft receipt lines. On confirmation, each line generates one receipt movement, one batch and one positive allocation.';


--
-- Name: goods_receipts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.goods_receipts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    supplier_name character varying(180),
    invoice_number character varying(100),
    received_date date NOT NULL,
    received_at timestamp with time zone NOT NULL,
    event_time_precision character varying(16) DEFAULT 'exact'::character varying NOT NULL,
    status character varying(16) DEFAULT 'draft'::character varying NOT NULL,
    idempotency_key uuid NOT NULL,
    created_by_user_id uuid NOT NULL,
    confirmed_by_user_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    confirmed_at timestamp with time zone,
    notes text,
    CONSTRAINT goods_receipts_confirmation_state_ck CHECK (((((status)::text = 'confirmed'::text) AND (confirmed_at IS NOT NULL) AND (confirmed_by_user_id IS NOT NULL)) OR (((status)::text = ANY ((ARRAY['draft'::character varying, 'cancelled'::character varying])::text[])) AND (confirmed_at IS NULL) AND (confirmed_by_user_id IS NULL)))),
    CONSTRAINT goods_receipts_event_time_precision_check CHECK (((event_time_precision)::text = ANY ((ARRAY['exact'::character varying, 'date_only'::character varying])::text[]))),
    CONSTRAINT goods_receipts_status_check CHECK (((status)::text = ANY ((ARRAY['draft'::character varying, 'confirmed'::character varying, 'cancelled'::character varying])::text[])))
);


--
-- Name: TABLE goods_receipts; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.goods_receipts IS 'Supplier delivery header. Drafts remain outside batches and the stock ledger until atomic confirmation.';


--
-- Name: measurement_units; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.measurement_units (
    code character varying(16) NOT NULL,
    display_name character varying(40) NOT NULL,
    dimension character varying(16) NOT NULL,
    decimal_places smallint NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    CONSTRAINT measurement_units_decimal_places_check CHECK (((decimal_places >= 0) AND (decimal_places <= 3))),
    CONSTRAINT measurement_units_dimension_check CHECK (((dimension)::text = ANY ((ARRAY['mass'::character varying, 'volume'::character varying, 'count'::character varying, 'package'::character varying])::text[])))
);


--
-- Name: movement_allocations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.movement_allocations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    movement_id uuid NOT NULL,
    product_id uuid NOT NULL,
    batch_id uuid NOT NULL,
    quantity_delta numeric(12,3) NOT NULL,
    allocation_method character varying(24) NOT NULL,
    reverses_allocation_id uuid,
    unit_cost_snapshot numeric(14,4),
    cost_amount_snapshot numeric(14,2),
    cost_status character varying(16) DEFAULT 'unknown'::character varying NOT NULL,
    cost_reconciled_at timestamp with time zone,
    cost_reconciled_by_user_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT movement_allocations_allocation_method_check CHECK (((allocation_method)::text = ANY ((ARRAY['receipt'::character varying, 'opening'::character varying, 'found'::character varying, 'fefo'::character varying, 'fifo'::character varying, 'manual_override'::character varying, 'adjustment'::character varying, 'reversal'::character varying, 'reconciliation'::character varying])::text[]))),
    CONSTRAINT movement_allocations_cost_ck CHECK (((((cost_status)::text = 'unknown'::text) AND (unit_cost_snapshot IS NULL) AND (cost_amount_snapshot IS NULL)) OR (((cost_status)::text = ANY ((ARRAY['provisional'::character varying, 'confirmed'::character varying])::text[])) AND (unit_cost_snapshot IS NOT NULL) AND (unit_cost_snapshot >= (0)::numeric) AND (cost_amount_snapshot IS NOT NULL) AND (cost_amount_snapshot >= (0)::numeric)))),
    CONSTRAINT movement_allocations_cost_status_check CHECK (((cost_status)::text = ANY ((ARRAY['unknown'::character varying, 'provisional'::character varying, 'confirmed'::character varying])::text[]))),
    CONSTRAINT movement_allocations_quantity_delta_check CHECK ((quantity_delta <> (0)::numeric))
);


--
-- Name: TABLE movement_allocations; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.movement_allocations IS 'Append-only signed batch quantity ledger. quantity_delta is always in the product base unit; only cost metadata may be reconciled.';


--
-- Name: COLUMN movement_allocations.quantity_delta; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.movement_allocations.quantity_delta IS 'Immutable signed quantity in the product base unit; positive adds stock and negative removes stock.';


--
-- Name: product_unit_conversions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_unit_conversions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    product_id uuid NOT NULL,
    input_unit_code character varying(16) NOT NULL,
    conversion_factor numeric(10,4) NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT product_unit_conversions_conversion_factor_check CHECK ((conversion_factor > (0)::numeric))
);


--
-- Name: products; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.products (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    name character varying(180) NOT NULL,
    category character varying(100) DEFAULT 'Uncategorized'::character varying NOT NULL,
    description text,
    sku character varying(80),
    barcode character varying(80),
    base_unit_code character varying(16) NOT NULL,
    tracks_expiry boolean DEFAULT true NOT NULL,
    default_shelf_life_days integer,
    expiry_warning_days smallint,
    default_storage_location_id uuid,
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT products_base_unit_ck CHECK (((base_unit_code)::text = ANY ((ARRAY['kg'::character varying, 'litre'::character varying, 'piece'::character varying])::text[]))),
    CONSTRAINT products_default_shelf_life_days_check CHECK (((default_shelf_life_days IS NULL) OR (default_shelf_life_days >= 0))),
    CONSTRAINT products_expiry_warning_days_check CHECK (((expiry_warning_days IS NULL) OR ((expiry_warning_days >= 0) AND (expiry_warning_days <= 365)))),
    CONSTRAINT products_status_check CHECK (((status)::text = ANY ((ARRAY['active'::character varying, 'discontinued'::character varying, 'archived'::character varying])::text[])))
);


--
-- Name: shortfall_resolutions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shortfall_resolutions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    shortfall_id uuid NOT NULL,
    product_id uuid NOT NULL,
    resolution_type character varying(32) NOT NULL,
    quantity numeric(12,3) NOT NULL,
    movement_allocation_id uuid,
    notes text,
    created_by_user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT shortfall_resolutions_link_ck CHECK (((((resolution_type)::text = ANY ((ARRAY['receipt_reconciliation'::character varying, 'adjustment_reconciliation'::character varying])::text[])) AND (movement_allocation_id IS NOT NULL)) OR (((resolution_type)::text = ANY ((ARRAY['write_off'::character varying, 'cancellation'::character varying])::text[])) AND (movement_allocation_id IS NULL)))),
    CONSTRAINT shortfall_resolutions_quantity_check CHECK ((quantity > (0)::numeric)),
    CONSTRAINT shortfall_resolutions_resolution_type_check CHECK (((resolution_type)::text = ANY ((ARRAY['receipt_reconciliation'::character varying, 'adjustment_reconciliation'::character varying, 'write_off'::character varying, 'cancellation'::character varying])::text[])))
);


--
-- Name: shortfalls; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shortfalls (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    movement_id uuid NOT NULL,
    product_id uuid NOT NULL,
    original_quantity numeric(12,3) NOT NULL,
    status character varying(24) DEFAULT 'open'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT shortfalls_original_quantity_check CHECK ((original_quantity > (0)::numeric)),
    CONSTRAINT shortfalls_status_check CHECK (((status)::text = ANY ((ARRAY['open'::character varying, 'partially_resolved'::character varying, 'resolved'::character varying, 'written_off'::character varying, 'cancelled'::character varying])::text[])))
);


--
-- Name: stock_movements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.stock_movements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    product_id uuid NOT NULL,
    goods_receipt_id uuid,
    movement_type character varying(24) NOT NULL,
    reason_code character varying(40),
    base_quantity numeric(12,3) NOT NULL,
    input_quantity numeric(12,3) NOT NULL,
    input_unit_code character varying(16) NOT NULL,
    conversion_factor_snapshot numeric(10,4) NOT NULL,
    transaction_date date NOT NULL,
    transaction_at timestamp with time zone NOT NULL,
    event_time_precision character varying(16) NOT NULL,
    source character varying(24) DEFAULT 'manual'::character varying NOT NULL,
    review_status character varying(16) DEFAULT 'confirmed'::character varying NOT NULL,
    idempotency_key uuid,
    reverses_movement_id uuid,
    created_by_user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    notes text,
    CONSTRAINT stock_movements_base_quantity_check CHECK ((base_quantity > (0)::numeric)),
    CONSTRAINT stock_movements_conversion_ck CHECK ((base_quantity = round((input_quantity * conversion_factor_snapshot), 3))),
    CONSTRAINT stock_movements_conversion_factor_snapshot_check CHECK ((conversion_factor_snapshot > (0)::numeric)),
    CONSTRAINT stock_movements_event_time_precision_check CHECK (((event_time_precision)::text = ANY ((ARRAY['exact'::character varying, 'date_only'::character varying])::text[]))),
    CONSTRAINT stock_movements_input_quantity_check CHECK ((input_quantity > (0)::numeric)),
    CONSTRAINT stock_movements_movement_type_check CHECK (((movement_type)::text = ANY ((ARRAY['receipt'::character varying, 'opening_stock'::character varying, 'found_stock'::character varying, 'usage'::character varying, 'waste'::character varying, 'adjustment'::character varying, 'reversal'::character varying])::text[]))),
    CONSTRAINT stock_movements_receipt_link_ck CHECK (((((movement_type)::text = 'receipt'::text) AND (goods_receipt_id IS NOT NULL)) OR (((movement_type)::text <> 'receipt'::text) AND (goods_receipt_id IS NULL)))),
    CONSTRAINT stock_movements_reversal_reference_ck CHECK (((((movement_type)::text = 'reversal'::text) AND (reverses_movement_id IS NOT NULL)) OR (((movement_type)::text <> 'reversal'::text) AND (reverses_movement_id IS NULL)))),
    CONSTRAINT stock_movements_review_status_check CHECK (((review_status)::text = 'confirmed'::text)),
    CONSTRAINT stock_movements_source_check CHECK (((source)::text = ANY ((ARRAY['manual'::character varying, 'opening'::character varying, 'import'::character varying, 'pos'::character varying, 'cv'::character varying, 'scale'::character varying, 'rfid'::character varying, 'system'::character varying])::text[]))),
    CONSTRAINT stock_movements_standalone_idempotency_ck CHECK (((goods_receipt_id IS NOT NULL) OR (idempotency_key IS NOT NULL)))
);


--
-- Name: TABLE stock_movements; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.stock_movements IS 'Append-only confirmed inventory movement headers. One movement is for one product.';


--
-- Name: COLUMN stock_movements.transaction_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.stock_movements.transaction_at IS 'Effective ordering timestamp. For date_only records it follows the documented operational convention and is not asserted to be the actual event time.';


--
-- Name: storage_locations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.storage_locations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    name character varying(120) NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    full_name character varying(160) NOT NULL,
    email character varying(254) NOT NULL,
    password_hash text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: v_batch_inventory; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.v_batch_inventory AS
 SELECT b.business_id,
    b.id AS batch_id,
    b.product_id,
    p.name AS product_name,
    p.base_unit_code,
    p.tracks_expiry,
    b.batch_code,
    b.expiry_precision,
    b.expiry_date,
    b.expires_at,
    (COALESCE(bb.on_hand_quantity, (0)::numeric))::numeric(12,3) AS on_hand_quantity,
        CASE
            WHEN (COALESCE(bb.on_hand_quantity, (0)::numeric) <= (0)::numeric) THEN (0)::numeric(12,3)
            WHEN (p.tracks_expiry = false) THEN COALESCE(bb.on_hand_quantity, (0)::numeric)
            WHEN ((b.expiry_precision)::text = ANY ((ARRAY['unknown'::character varying, 'not_tracked'::character varying])::text[])) THEN (0)::numeric(12,3)
            WHEN (b.expires_at > now()) THEN COALESCE(bb.on_hand_quantity, (0)::numeric)
            ELSE (0)::numeric(12,3)
        END AS available_quantity,
        CASE
            WHEN (COALESCE(bb.on_hand_quantity, (0)::numeric) <= (0)::numeric) THEN (0)::numeric(12,3)
            WHEN ((p.tracks_expiry = true) AND (b.expires_at IS NOT NULL) AND (b.expires_at <= now())) THEN COALESCE(bb.on_hand_quantity, (0)::numeric)
            ELSE (0)::numeric(12,3)
        END AS expired_quantity,
        CASE
            WHEN (COALESCE(bb.on_hand_quantity, (0)::numeric) <= (0)::numeric) THEN 'depleted'::text
            WHEN (p.tracks_expiry = false) THEN 'not_tracked'::text
            WHEN ((b.expiry_precision)::text = 'unknown'::text) THEN 'unknown_expiry'::text
            WHEN (b.expires_at <= now()) THEN 'expired'::text
            WHEN (((b.expires_at AT TIME ZONE bus.timezone))::date = ((now() AT TIME ZONE bus.timezone))::date) THEN 'expires_today'::text
            WHEN (((b.expires_at AT TIME ZONE bus.timezone))::date <= (((now() AT TIME ZONE bus.timezone))::date + (COALESCE(p.expiry_warning_days, bus.default_expiry_warning_days))::integer)) THEN 'expiring_soon'::text
            ELSE 'normal'::text
        END AS expiry_status,
    COALESCE(p.expiry_warning_days, bus.default_expiry_warning_days) AS warning_days,
    b.storage_location_id,
    COALESCE(b.storage_location_id, p.default_storage_location_id) AS effective_storage_location_id
   FROM (((public.batches b
     JOIN public.products p ON (((p.id = b.product_id) AND (p.business_id = b.business_id))))
     JOIN public.businesses bus ON ((bus.id = b.business_id)))
     LEFT JOIN public.batch_balances bb ON ((bb.batch_id = b.id)));


--
-- Name: v_batch_ledger_reconciliation; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.v_batch_ledger_reconciliation AS
 SELECT b.business_id,
    b.id AS batch_id,
    (COALESCE(bb.on_hand_quantity, (0)::numeric))::numeric(12,3) AS cached_on_hand_quantity,
    (COALESCE(sum(ma.quantity_delta), (0)::numeric))::numeric(12,3) AS ledger_quantity,
    ((COALESCE(bb.on_hand_quantity, (0)::numeric) - COALESCE(sum(ma.quantity_delta), (0)::numeric)))::numeric(12,3) AS difference
   FROM ((public.batches b
     LEFT JOIN public.batch_balances bb ON ((bb.batch_id = b.id)))
     LEFT JOIN public.movement_allocations ma ON ((ma.batch_id = b.id)))
  GROUP BY b.business_id, b.id, bb.on_hand_quantity;


--
-- Name: audit_logs audit_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_pkey PRIMARY KEY (id);


--
-- Name: batch_balances batch_balances_batch_id_business_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.batch_balances
    ADD CONSTRAINT batch_balances_batch_id_business_id_key UNIQUE (batch_id, business_id);


--
-- Name: batch_balances batch_balances_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.batch_balances
    ADD CONSTRAINT batch_balances_pkey PRIMARY KEY (batch_id);


--
-- Name: batches batches_id_business_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.batches
    ADD CONSTRAINT batches_id_business_id_key UNIQUE (id, business_id);


--
-- Name: batches batches_id_business_id_product_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.batches
    ADD CONSTRAINT batches_id_business_id_product_id_key UNIQUE (id, business_id, product_id);


--
-- Name: batches batches_origin_movement_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.batches
    ADD CONSTRAINT batches_origin_movement_id_key UNIQUE (origin_movement_id);


--
-- Name: batches batches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.batches
    ADD CONSTRAINT batches_pkey PRIMARY KEY (id);


--
-- Name: business_members business_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.business_members
    ADD CONSTRAINT business_members_pkey PRIMARY KEY (business_id, user_id);


--
-- Name: businesses businesses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.businesses
    ADD CONSTRAINT businesses_pkey PRIMARY KEY (id);


--
-- Name: goods_receipt_items goods_receipt_items_created_batch_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.goods_receipt_items
    ADD CONSTRAINT goods_receipt_items_created_batch_id_key UNIQUE (created_batch_id);


--
-- Name: goods_receipt_items goods_receipt_items_created_movement_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.goods_receipt_items
    ADD CONSTRAINT goods_receipt_items_created_movement_id_key UNIQUE (created_movement_id);


--
-- Name: goods_receipt_items goods_receipt_items_goods_receipt_id_line_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.goods_receipt_items
    ADD CONSTRAINT goods_receipt_items_goods_receipt_id_line_number_key UNIQUE (goods_receipt_id, line_number);


--
-- Name: goods_receipt_items goods_receipt_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.goods_receipt_items
    ADD CONSTRAINT goods_receipt_items_pkey PRIMARY KEY (id);


--
-- Name: goods_receipts goods_receipts_business_id_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.goods_receipts
    ADD CONSTRAINT goods_receipts_business_id_idempotency_key_key UNIQUE (business_id, idempotency_key);


--
-- Name: goods_receipts goods_receipts_id_business_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.goods_receipts
    ADD CONSTRAINT goods_receipts_id_business_id_key UNIQUE (id, business_id);


--
-- Name: goods_receipts goods_receipts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.goods_receipts
    ADD CONSTRAINT goods_receipts_pkey PRIMARY KEY (id);


--
-- Name: measurement_units measurement_units_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.measurement_units
    ADD CONSTRAINT measurement_units_pkey PRIMARY KEY (code);


--
-- Name: movement_allocations movement_allocations_id_business_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.movement_allocations
    ADD CONSTRAINT movement_allocations_id_business_id_key UNIQUE (id, business_id);


--
-- Name: movement_allocations movement_allocations_id_business_id_product_id_batch_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.movement_allocations
    ADD CONSTRAINT movement_allocations_id_business_id_product_id_batch_id_key UNIQUE (id, business_id, product_id, batch_id);


--
-- Name: movement_allocations movement_allocations_id_business_id_product_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.movement_allocations
    ADD CONSTRAINT movement_allocations_id_business_id_product_id_key UNIQUE (id, business_id, product_id);


--
-- Name: movement_allocations movement_allocations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.movement_allocations
    ADD CONSTRAINT movement_allocations_pkey PRIMARY KEY (id);


--
-- Name: product_unit_conversions product_unit_conversions_id_business_id_product_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_unit_conversions
    ADD CONSTRAINT product_unit_conversions_id_business_id_product_id_key UNIQUE (id, business_id, product_id);


--
-- Name: product_unit_conversions product_unit_conversions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_unit_conversions
    ADD CONSTRAINT product_unit_conversions_pkey PRIMARY KEY (id);


--
-- Name: products products_id_business_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_id_business_id_key UNIQUE (id, business_id);


--
-- Name: products products_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_pkey PRIMARY KEY (id);


--
-- Name: shortfall_resolutions shortfall_resolutions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shortfall_resolutions
    ADD CONSTRAINT shortfall_resolutions_pkey PRIMARY KEY (id);


--
-- Name: shortfalls shortfalls_id_business_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shortfalls
    ADD CONSTRAINT shortfalls_id_business_id_key UNIQUE (id, business_id);


--
-- Name: shortfalls shortfalls_id_business_id_product_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shortfalls
    ADD CONSTRAINT shortfalls_id_business_id_product_id_key UNIQUE (id, business_id, product_id);


--
-- Name: shortfalls shortfalls_movement_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shortfalls
    ADD CONSTRAINT shortfalls_movement_id_key UNIQUE (movement_id);


--
-- Name: shortfalls shortfalls_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shortfalls
    ADD CONSTRAINT shortfalls_pkey PRIMARY KEY (id);


--
-- Name: stock_movements stock_movements_id_business_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_id_business_id_key UNIQUE (id, business_id);


--
-- Name: stock_movements stock_movements_id_business_id_product_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_id_business_id_product_id_key UNIQUE (id, business_id, product_id);


--
-- Name: stock_movements stock_movements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_pkey PRIMARY KEY (id);


--
-- Name: storage_locations storage_locations_business_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.storage_locations
    ADD CONSTRAINT storage_locations_business_id_name_key UNIQUE (business_id, name);


--
-- Name: storage_locations storage_locations_id_business_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.storage_locations
    ADD CONSTRAINT storage_locations_id_business_id_key UNIQUE (id, business_id);


--
-- Name: storage_locations storage_locations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.storage_locations
    ADD CONSTRAINT storage_locations_pkey PRIMARY KEY (id);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: audit_logs_actor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_logs_actor_idx ON public.audit_logs USING btree (business_id, actor_user_id, created_at DESC);


--
-- Name: audit_logs_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_logs_created_idx ON public.audit_logs USING btree (business_id, created_at DESC);


--
-- Name: audit_logs_entity_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_logs_entity_idx ON public.audit_logs USING btree (business_id, entity_type, entity_id, created_at DESC);


--
-- Name: batch_balances_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX batch_balances_business_idx ON public.batch_balances USING btree (business_id);


--
-- Name: batches_business_expiry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX batches_business_expiry_idx ON public.batches USING btree (business_id, expires_at) WHERE (expires_at IS NOT NULL);


--
-- Name: batches_business_product_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX batches_business_product_created_idx ON public.batches USING btree (business_id, product_id, created_at DESC);


--
-- Name: batches_location_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX batches_location_idx ON public.batches USING btree (business_id, storage_location_id);


--
-- Name: batches_product_expiry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX batches_product_expiry_idx ON public.batches USING btree (business_id, product_id, expires_at, created_at);


--
-- Name: business_members_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX business_members_user_idx ON public.business_members USING btree (user_id);


--
-- Name: goods_receipt_items_receipt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX goods_receipt_items_receipt_idx ON public.goods_receipt_items USING btree (goods_receipt_id, line_number);


--
-- Name: goods_receipts_business_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX goods_receipts_business_date_idx ON public.goods_receipts USING btree (business_id, received_date DESC);


--
-- Name: goods_receipts_business_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX goods_receipts_business_status_idx ON public.goods_receipts USING btree (business_id, status);


--
-- Name: goods_receipts_invoice_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX goods_receipts_invoice_idx ON public.goods_receipts USING btree (business_id, invoice_number) WHERE (invoice_number IS NOT NULL);


--
-- Name: movement_allocations_batch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX movement_allocations_batch_idx ON public.movement_allocations USING btree (business_id, batch_id, created_at);


--
-- Name: movement_allocations_business_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX movement_allocations_business_created_idx ON public.movement_allocations USING btree (business_id, created_at DESC);


--
-- Name: movement_allocations_movement_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX movement_allocations_movement_idx ON public.movement_allocations USING btree (movement_id);


--
-- Name: movement_allocations_reversal_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX movement_allocations_reversal_idx ON public.movement_allocations USING btree (reverses_allocation_id) WHERE (reverses_allocation_id IS NOT NULL);


--
-- Name: product_unit_conversions_active_unique_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX product_unit_conversions_active_unique_idx ON public.product_unit_conversions USING btree (business_id, product_id, input_unit_code) WHERE (is_active = true);


--
-- Name: product_unit_conversions_product_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX product_unit_conversions_product_idx ON public.product_unit_conversions USING btree (business_id, product_id, is_active);


--
-- Name: products_business_barcode_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX products_business_barcode_unique ON public.products USING btree (business_id, barcode) WHERE (barcode IS NOT NULL);


--
-- Name: products_business_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX products_business_name_idx ON public.products USING btree (business_id, name);


--
-- Name: products_business_sku_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX products_business_sku_unique ON public.products USING btree (business_id, sku) WHERE (sku IS NOT NULL);


--
-- Name: products_business_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX products_business_status_idx ON public.products USING btree (business_id, status);


--
-- Name: shortfall_resolutions_shortfall_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX shortfall_resolutions_shortfall_idx ON public.shortfall_resolutions USING btree (shortfall_id, created_at);


--
-- Name: shortfalls_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX shortfalls_open_idx ON public.shortfalls USING btree (business_id, status, created_at) WHERE ((status)::text = ANY ((ARRAY['open'::character varying, 'partially_resolved'::character varying])::text[]));


--
-- Name: stock_movements_idempotency_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX stock_movements_idempotency_unique ON public.stock_movements USING btree (business_id, idempotency_key) WHERE (idempotency_key IS NOT NULL);


--
-- Name: stock_movements_product_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX stock_movements_product_date_idx ON public.stock_movements USING btree (business_id, product_id, transaction_at, id);


--
-- Name: stock_movements_receipt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX stock_movements_receipt_idx ON public.stock_movements USING btree (goods_receipt_id) WHERE (goods_receipt_id IS NOT NULL);


--
-- Name: stock_movements_type_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX stock_movements_type_date_idx ON public.stock_movements USING btree (business_id, movement_type, transaction_date DESC);


--
-- Name: users_email_lower_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX users_email_lower_idx ON public.users USING btree (lower((email)::text));


--
-- Name: audit_logs audit_logs_immutable_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_logs_immutable_trg BEFORE DELETE OR UPDATE ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.ft_reject_audit_log_mutation();


--
-- Name: batches batches_normalize_expiry_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER batches_normalize_expiry_trg BEFORE INSERT OR UPDATE ON public.batches FOR EACH ROW EXECUTE FUNCTION public.ft_normalize_batch_expiry();


--
-- Name: goods_receipt_items goods_receipt_items_base_precision_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER goods_receipt_items_base_precision_trg BEFORE INSERT OR UPDATE ON public.goods_receipt_items FOR EACH ROW EXECUTE FUNCTION public.ft_validate_base_quantity_precision();


--
-- Name: goods_receipt_items goods_receipt_items_draft_guard_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER goods_receipt_items_draft_guard_trg BEFORE INSERT OR DELETE OR UPDATE ON public.goods_receipt_items FOR EACH ROW EXECUTE FUNCTION public.ft_guard_goods_receipt_item_mutation();


--
-- Name: goods_receipt_items goods_receipt_items_expiry_guard_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER goods_receipt_items_expiry_guard_trg BEFORE INSERT OR UPDATE ON public.goods_receipt_items FOR EACH ROW EXECUTE FUNCTION public.ft_validate_receipt_item_expiry();


--
-- Name: goods_receipt_items goods_receipt_items_input_precision_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER goods_receipt_items_input_precision_trg BEFORE INSERT OR UPDATE ON public.goods_receipt_items FOR EACH ROW EXECUTE FUNCTION public.ft_validate_input_unit_precision();


--
-- Name: goods_receipts goods_receipts_confirmation_guard_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER goods_receipts_confirmation_guard_trg BEFORE UPDATE OF status ON public.goods_receipts FOR EACH ROW EXECUTE FUNCTION public.ft_validate_goods_receipt_confirmation();


--
-- Name: goods_receipts goods_receipts_immutable_after_close_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER goods_receipts_immutable_after_close_trg BEFORE DELETE OR UPDATE ON public.goods_receipts FOR EACH ROW EXECUTE FUNCTION public.ft_guard_confirmed_goods_receipt();


--
-- Name: goods_receipts goods_receipts_normalize_time_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER goods_receipts_normalize_time_trg BEFORE INSERT OR UPDATE ON public.goods_receipts FOR EACH ROW EXECUTE FUNCTION public.ft_normalize_goods_receipt_time();


--
-- Name: movement_allocations movement_allocations_base_precision_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER movement_allocations_base_precision_trg BEFORE INSERT OR UPDATE ON public.movement_allocations FOR EACH ROW EXECUTE FUNCTION public.ft_validate_base_quantity_precision();


--
-- Name: movement_allocations movement_allocations_direction_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER movement_allocations_direction_trg BEFORE INSERT ON public.movement_allocations FOR EACH ROW EXECUTE FUNCTION public.ft_validate_allocation_direction();


--
-- Name: movement_allocations movement_allocations_immutable_quantity_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER movement_allocations_immutable_quantity_trg BEFORE DELETE OR UPDATE ON public.movement_allocations FOR EACH ROW EXECUTE FUNCTION public.ft_protect_allocation_quantity_ledger();


--
-- Name: products products_archive_guard_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER products_archive_guard_trg BEFORE UPDATE OF status ON public.products FOR EACH ROW EXECUTE FUNCTION public.ft_guard_product_archive();


--
-- Name: products products_base_unit_lock_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER products_base_unit_lock_trg BEFORE UPDATE OF base_unit_code, tracks_expiry ON public.products FOR EACH ROW EXECUTE FUNCTION public.ft_prevent_product_base_unit_change();


--
-- Name: stock_movements stock_movements_base_precision_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER stock_movements_base_precision_trg BEFORE INSERT OR UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.ft_validate_base_quantity_precision();


--
-- Name: stock_movements stock_movements_immutable_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER stock_movements_immutable_trg BEFORE DELETE OR UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.ft_reject_stock_movement_mutation();


--
-- Name: stock_movements stock_movements_input_precision_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER stock_movements_input_precision_trg BEFORE INSERT OR UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.ft_validate_input_unit_precision();


--
-- Name: stock_movements stock_movements_normalize_time_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER stock_movements_normalize_time_trg BEFORE INSERT ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.ft_normalize_movement_time();


--
-- Name: stock_movements stock_movements_product_status_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER stock_movements_product_status_trg BEFORE INSERT ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.ft_validate_product_movement_status();


--
-- Name: audit_logs audit_logs_actor_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_actor_fk FOREIGN KEY (business_id, actor_user_id) REFERENCES public.business_members(business_id, user_id) ON DELETE RESTRICT;


--
-- Name: audit_logs audit_logs_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT;


--
-- Name: batch_balances batch_balances_batch_business_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.batch_balances
    ADD CONSTRAINT batch_balances_batch_business_fk FOREIGN KEY (batch_id, business_id) REFERENCES public.batches(id, business_id) ON DELETE RESTRICT;


--
-- Name: batch_balances batch_balances_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.batch_balances
    ADD CONSTRAINT batch_balances_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT;


--
-- Name: batches batches_location_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.batches
    ADD CONSTRAINT batches_location_fk FOREIGN KEY (storage_location_id, business_id) REFERENCES public.storage_locations(id, business_id) ON DELETE RESTRICT;


--
-- Name: batches batches_origin_movement_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.batches
    ADD CONSTRAINT batches_origin_movement_fk FOREIGN KEY (origin_movement_id, business_id, product_id) REFERENCES public.stock_movements(id, business_id, product_id) ON DELETE RESTRICT;


--
-- Name: batches batches_product_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.batches
    ADD CONSTRAINT batches_product_fk FOREIGN KEY (product_id, business_id) REFERENCES public.products(id, business_id) ON DELETE RESTRICT;


--
-- Name: business_members business_members_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.business_members
    ADD CONSTRAINT business_members_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT;


--
-- Name: business_members business_members_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.business_members
    ADD CONSTRAINT business_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE RESTRICT;


--
-- Name: goods_receipt_items goods_receipt_items_batch_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.goods_receipt_items
    ADD CONSTRAINT goods_receipt_items_batch_fk FOREIGN KEY (created_batch_id, business_id, product_id) REFERENCES public.batches(id, business_id, product_id) ON DELETE RESTRICT;


--
-- Name: goods_receipt_items goods_receipt_items_input_unit_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.goods_receipt_items
    ADD CONSTRAINT goods_receipt_items_input_unit_code_fkey FOREIGN KEY (input_unit_code) REFERENCES public.measurement_units(code);


--
-- Name: goods_receipt_items goods_receipt_items_location_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.goods_receipt_items
    ADD CONSTRAINT goods_receipt_items_location_fk FOREIGN KEY (storage_location_id, business_id) REFERENCES public.storage_locations(id, business_id) ON DELETE RESTRICT;


--
-- Name: goods_receipt_items goods_receipt_items_movement_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.goods_receipt_items
    ADD CONSTRAINT goods_receipt_items_movement_fk FOREIGN KEY (created_movement_id, business_id, product_id) REFERENCES public.stock_movements(id, business_id, product_id) ON DELETE RESTRICT;


--
-- Name: goods_receipt_items goods_receipt_items_product_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.goods_receipt_items
    ADD CONSTRAINT goods_receipt_items_product_fk FOREIGN KEY (product_id, business_id) REFERENCES public.products(id, business_id) ON DELETE RESTRICT;


--
-- Name: goods_receipt_items goods_receipt_items_receipt_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.goods_receipt_items
    ADD CONSTRAINT goods_receipt_items_receipt_fk FOREIGN KEY (goods_receipt_id, business_id) REFERENCES public.goods_receipts(id, business_id) ON DELETE RESTRICT;


--
-- Name: goods_receipts goods_receipts_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.goods_receipts
    ADD CONSTRAINT goods_receipts_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT;


--
-- Name: goods_receipts goods_receipts_confirmer_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.goods_receipts
    ADD CONSTRAINT goods_receipts_confirmer_fk FOREIGN KEY (business_id, confirmed_by_user_id) REFERENCES public.business_members(business_id, user_id) ON DELETE RESTRICT;


--
-- Name: goods_receipts goods_receipts_creator_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.goods_receipts
    ADD CONSTRAINT goods_receipts_creator_fk FOREIGN KEY (business_id, created_by_user_id) REFERENCES public.business_members(business_id, user_id) ON DELETE RESTRICT;


--
-- Name: movement_allocations movement_allocations_batch_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.movement_allocations
    ADD CONSTRAINT movement_allocations_batch_fk FOREIGN KEY (batch_id, business_id, product_id) REFERENCES public.batches(id, business_id, product_id) ON DELETE RESTRICT;


--
-- Name: movement_allocations movement_allocations_cost_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.movement_allocations
    ADD CONSTRAINT movement_allocations_cost_fk FOREIGN KEY (business_id, cost_reconciled_by_user_id) REFERENCES public.business_members(business_id, user_id) ON DELETE RESTRICT;


--
-- Name: movement_allocations movement_allocations_movement_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.movement_allocations
    ADD CONSTRAINT movement_allocations_movement_fk FOREIGN KEY (movement_id, business_id, product_id) REFERENCES public.stock_movements(id, business_id, product_id) ON DELETE RESTRICT;


--
-- Name: movement_allocations movement_allocations_reversal_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.movement_allocations
    ADD CONSTRAINT movement_allocations_reversal_fk FOREIGN KEY (reverses_allocation_id, business_id, product_id, batch_id) REFERENCES public.movement_allocations(id, business_id, product_id, batch_id) ON DELETE RESTRICT;


--
-- Name: product_unit_conversions product_unit_conversions_input_unit_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_unit_conversions
    ADD CONSTRAINT product_unit_conversions_input_unit_code_fkey FOREIGN KEY (input_unit_code) REFERENCES public.measurement_units(code);


--
-- Name: product_unit_conversions product_unit_conversions_product_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_unit_conversions
    ADD CONSTRAINT product_unit_conversions_product_fk FOREIGN KEY (product_id, business_id) REFERENCES public.products(id, business_id) ON DELETE RESTRICT;


--
-- Name: products products_base_unit_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_base_unit_code_fkey FOREIGN KEY (base_unit_code) REFERENCES public.measurement_units(code);


--
-- Name: products products_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT;


--
-- Name: products products_default_location_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_default_location_fk FOREIGN KEY (default_storage_location_id, business_id) REFERENCES public.storage_locations(id, business_id) ON DELETE RESTRICT;


--
-- Name: shortfall_resolutions shortfall_resolutions_allocation_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shortfall_resolutions
    ADD CONSTRAINT shortfall_resolutions_allocation_fk FOREIGN KEY (movement_allocation_id, business_id, product_id) REFERENCES public.movement_allocations(id, business_id, product_id) ON DELETE RESTRICT;


--
-- Name: shortfall_resolutions shortfall_resolutions_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shortfall_resolutions
    ADD CONSTRAINT shortfall_resolutions_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT;


--
-- Name: shortfall_resolutions shortfall_resolutions_creator_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shortfall_resolutions
    ADD CONSTRAINT shortfall_resolutions_creator_fk FOREIGN KEY (business_id, created_by_user_id) REFERENCES public.business_members(business_id, user_id) ON DELETE RESTRICT;


--
-- Name: shortfall_resolutions shortfall_resolutions_shortfall_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shortfall_resolutions
    ADD CONSTRAINT shortfall_resolutions_shortfall_fk FOREIGN KEY (shortfall_id, business_id, product_id) REFERENCES public.shortfalls(id, business_id, product_id) ON DELETE RESTRICT;


--
-- Name: shortfalls shortfalls_movement_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shortfalls
    ADD CONSTRAINT shortfalls_movement_fk FOREIGN KEY (movement_id, business_id, product_id) REFERENCES public.stock_movements(id, business_id, product_id) ON DELETE RESTRICT;


--
-- Name: stock_movements stock_movements_business_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_business_fk FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT;


--
-- Name: stock_movements stock_movements_creator_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_creator_fk FOREIGN KEY (business_id, created_by_user_id) REFERENCES public.business_members(business_id, user_id) ON DELETE RESTRICT;


--
-- Name: stock_movements stock_movements_input_unit_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_input_unit_code_fkey FOREIGN KEY (input_unit_code) REFERENCES public.measurement_units(code);


--
-- Name: stock_movements stock_movements_product_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_product_fk FOREIGN KEY (product_id, business_id) REFERENCES public.products(id, business_id) ON DELETE RESTRICT;


--
-- Name: stock_movements stock_movements_receipt_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_receipt_fk FOREIGN KEY (goods_receipt_id, business_id) REFERENCES public.goods_receipts(id, business_id) ON DELETE RESTRICT;


--
-- Name: stock_movements stock_movements_reversal_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_reversal_fk FOREIGN KEY (reverses_movement_id, business_id, product_id) REFERENCES public.stock_movements(id, business_id, product_id) ON DELETE RESTRICT;


--
-- Name: storage_locations storage_locations_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.storage_locations
    ADD CONSTRAINT storage_locations_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT;


--
-- PostgreSQL database dump complete
--

SELECT pg_catalog.set_config('search_path', 'public', false);

