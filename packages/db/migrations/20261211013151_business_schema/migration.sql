CREATE TYPE "currency" AS ENUM('GBP', 'EUR');--> statement-breakpoint
CREATE TYPE "delivery_country" AS ENUM('GB', 'IE');--> statement-breakpoint
CREATE TYPE "notification_status" AS ENUM('pending', 'processing', 'sent', 'failed');--> statement-breakpoint
CREATE TYPE "notification_type" AS ENUM('order_confirmation', 'refund_confirmation');--> statement-breakpoint
CREATE TYPE "order_status" AS ENUM('pending_payment', 'confirmed', 'expired', 'refunded');--> statement-breakpoint
CREATE TYPE "payment_attempt_status" AS ENUM('succeeded', 'failed');--> statement-breakpoint
CREATE TYPE "product_category" AS ENUM('furniture', 'electronics');--> statement-breakpoint
CREATE TYPE "refund_request_status" AS ENUM('pending', 'processing', 'succeeded', 'failed');--> statement-breakpoint
CREATE TABLE "coupon_redemptions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"customer_id" text NOT NULL,
	"coupon_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"redeemed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coupon_redemptions_customer_id_coupon_id_key" UNIQUE("customer_id","coupon_id")
);
--> statement-breakpoint
CREATE TABLE "coupons" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"code" text NOT NULL,
	"code_normalized" text GENERATED ALWAYS AS (upper("coupons"."code")) STORED NOT NULL CONSTRAINT "coupons_code_normalized_key" UNIQUE,
	"discount_rate_bps" integer NOT NULL,
	"category" "product_category",
	"expired" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coupons_code_check" CHECK ("code" <> '' AND "code" = btrim("code")),
	CONSTRAINT "coupons_discount_rate_bps_check" CHECK ("discount_rate_bps" > 0 AND "discount_rate_bps" < 10000)
);
--> statement-breakpoint
CREATE TABLE "customers" (
	"id" text PRIMARY KEY,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_normalized" text GENERATED ALWAYS AS (lower("customers"."email")) STORED NOT NULL CONSTRAINT "customers_email_normalized_key" UNIQUE,
	"delivery_country" "delivery_country" NOT NULL,
	"order_currency" "currency" NOT NULL,
	"completed_orders_count" integer DEFAULT 0 NOT NULL,
	"abandoned_orders_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customers_id_check" CHECK (btrim("id") <> ''),
	CONSTRAINT "customers_email_check" CHECK ("email" <> '' AND "email" = btrim("email")),
	CONSTRAINT "customers_completed_orders_count_check" CHECK ("completed_orders_count" >= 0),
	CONSTRAINT "customers_abandoned_orders_count_check" CHECK ("abandoned_orders_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "email_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"notification_id" uuid NOT NULL CONSTRAINT "email_deliveries_notification_id_key" UNIQUE,
	"provider_reference" text NOT NULL,
	"subject" text NOT NULL,
	"html_body" text NOT NULL,
	"text_body" text NOT NULL,
	"delivered_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_deliveries_provider_reference_check" CHECK ("provider_reference" <> '')
);
--> statement-breakpoint
CREATE TABLE "exchange_rates" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"base_currency" "currency" NOT NULL,
	"quote_currency" "currency" NOT NULL,
	"rate" numeric NOT NULL,
	"provider" text NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"retrieved_at" timestamp with time zone NOT NULL,
	CONSTRAINT "exchange_rates_provider_pair_key" UNIQUE("provider","base_currency","quote_currency"),
	CONSTRAINT "exchange_rates_pair_check" CHECK ("base_currency" = 'GBP' AND "quote_currency" = 'EUR'),
	CONSTRAINT "exchange_rates_rate_check" CHECK ("rate" > 0),
	CONSTRAINT "exchange_rates_provider_check" CHECK ("provider" <> '')
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"operation" text NOT NULL,
	"key" text NOT NULL,
	"request_hash" text NOT NULL,
	"response_status" integer,
	"response_body" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "idempotency_keys_operation_key_key" UNIQUE("operation","key"),
	CONSTRAINT "idempotency_keys_operation_check" CHECK ("operation" <> ''),
	CONSTRAINT "idempotency_keys_key_check" CHECK ("key" <> ''),
	CONSTRAINT "idempotency_keys_request_hash_check" CHECK ("request_hash" <> ''),
	CONSTRAINT "idempotency_keys_completion_check" CHECK (("completed_at" IS NULL AND "response_status" IS NULL AND "response_body" IS NULL)
                OR ("completed_at" IS NOT NULL AND "response_status" BETWEEN 100 AND 599))
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"order_id" uuid NOT NULL,
	"type" "notification_type" NOT NULL,
	"recipient_email" text NOT NULL,
	"status" "notification_status" DEFAULT 'pending'::"notification_status" NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"execution_generation" integer DEFAULT 1 NOT NULL,
	"lease_token" uuid,
	"lease_expires_at" timestamp with time zone,
	"last_failure_code" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_order_id_type_key" UNIQUE("order_id","type"),
	CONSTRAINT "notifications_recipient_email_check" CHECK ("recipient_email" <> ''),
	CONSTRAINT "notifications_attempt_count_check" CHECK ("attempt_count" >= 0),
	CONSTRAINT "notifications_execution_generation_check" CHECK ("execution_generation" >= 1),
	CONSTRAINT "notifications_status_check" CHECK (CASE "status"
                WHEN 'sent' THEN "sent_at" IS NOT NULL
                WHEN 'processing' THEN "sent_at" IS NULL AND "lease_token" IS NOT NULL AND "lease_expires_at" IS NOT NULL
                ELSE "sent_at" IS NULL
            END)
);
--> statement-breakpoint
CREATE TABLE "order_item_discounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"order_item_id" uuid NOT NULL,
	"coupon_id" uuid NOT NULL,
	"coupon_code" text NOT NULL,
	"coupon_category" "product_category",
	"discount_rate_bps" integer NOT NULL,
	"position" integer NOT NULL,
	"amount_before_minor" bigint NOT NULL,
	"discount_minor" bigint NOT NULL,
	"amount_after_minor" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_item_discounts_order_item_id_coupon_id_key" UNIQUE("order_item_id","coupon_id"),
	CONSTRAINT "order_item_discounts_order_item_id_position_key" UNIQUE("order_item_id","position"),
	CONSTRAINT "order_item_discounts_position_check" CHECK ("position" >= 1),
	CONSTRAINT "order_item_discounts_discount_rate_bps_check" CHECK ("discount_rate_bps" > 0 AND "discount_rate_bps" < 10000),
	CONSTRAINT "order_item_discounts_amounts_check" CHECK ("amount_before_minor" >= 0 AND "discount_minor" >= 0 AND "amount_after_minor" >= 0
                AND "amount_after_minor" = "amount_before_minor" - "discount_minor")
);
--> statement-breakpoint
CREATE TABLE "order_items" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"order_id" uuid NOT NULL,
	"product_id" text NOT NULL,
	"product_name" text NOT NULL,
	"product_category" "product_category",
	"quantity" integer NOT NULL,
	"currency" "currency" NOT NULL,
	"unit_price_minor" bigint NOT NULL,
	"source_currency" "currency" NOT NULL,
	"source_unit_price_minor" bigint NOT NULL,
	"exchange_rate" numeric,
	"fx_provider" text,
	"fx_observed_at" timestamp with time zone,
	"subtotal_minor" bigint NOT NULL,
	"discount_minor" bigint NOT NULL,
	"net_minor" bigint NOT NULL,
	"vat_minor" bigint NOT NULL,
	"total_minor" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_items_order_id_product_id_key" UNIQUE("order_id","product_id"),
	CONSTRAINT "order_items_quantity_check" CHECK ("quantity" > 0),
	CONSTRAINT "order_items_amounts_check" CHECK ("unit_price_minor" >= 0 AND "source_unit_price_minor" >= 0 AND "subtotal_minor" >= 0
                AND "discount_minor" >= 0 AND "net_minor" >= 0 AND "vat_minor" >= 0 AND "total_minor" >= 0),
	CONSTRAINT "order_items_subtotal_check" CHECK ("subtotal_minor" = "unit_price_minor" * "quantity"),
	CONSTRAINT "order_items_discount_check" CHECK ("discount_minor" <= "subtotal_minor"),
	CONSTRAINT "order_items_net_check" CHECK ("net_minor" = "subtotal_minor" - "discount_minor"),
	CONSTRAINT "order_items_total_check" CHECK ("total_minor" = "net_minor" + "vat_minor"),
	CONSTRAINT "order_items_conversion_check" CHECK (("source_currency" = "currency"
                    AND "exchange_rate" IS NULL AND "fx_provider" IS NULL AND "fx_observed_at" IS NULL
                    AND "unit_price_minor" = "source_unit_price_minor")
                OR ("source_currency" <> "currency"
                    AND "exchange_rate" IS NOT NULL AND "exchange_rate" > 0 AND "fx_provider" IS NOT NULL AND "fx_observed_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"customer_id" text NOT NULL,
	"status" "order_status" DEFAULT 'pending_payment'::"order_status" NOT NULL,
	"customer_name" text NOT NULL,
	"customer_email" text NOT NULL,
	"delivery_country" "delivery_country" NOT NULL,
	"currency" "currency" NOT NULL,
	"vat_rate_bps" integer NOT NULL,
	"subtotal_minor" bigint NOT NULL,
	"discount_minor" bigint NOT NULL,
	"net_minor" bigint NOT NULL,
	"product_vat_minor" bigint NOT NULL,
	"shipping_minor" bigint NOT NULL,
	"shipping_vat_minor" bigint NOT NULL,
	"vat_minor" bigint NOT NULL,
	"total_minor" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"paid_at" timestamp with time zone,
	"expired_at" timestamp with time zone,
	"refunded_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_id_customer_id_key" UNIQUE("id","customer_id"),
	CONSTRAINT "orders_id_currency_key" UNIQUE("id","currency"),
	CONSTRAINT "orders_id_currency_total_minor_key" UNIQUE("id","currency","total_minor"),
	CONSTRAINT "orders_customer_email_check" CHECK ("customer_email" <> ''),
	CONSTRAINT "orders_vat_rate_bps_check" CHECK ("vat_rate_bps" >= 0 AND "vat_rate_bps" < 10000),
	CONSTRAINT "orders_amounts_check" CHECK ("subtotal_minor" >= 0 AND "discount_minor" >= 0 AND "net_minor" >= 0
                AND "product_vat_minor" >= 0 AND "shipping_minor" >= 0 AND "shipping_vat_minor" >= 0
                AND "vat_minor" >= 0 AND "total_minor" >= 0),
	CONSTRAINT "orders_discount_check" CHECK ("discount_minor" <= "subtotal_minor"),
	CONSTRAINT "orders_net_check" CHECK ("net_minor" = "subtotal_minor" - "discount_minor"),
	CONSTRAINT "orders_vat_check" CHECK ("vat_minor" = "product_vat_minor" + "shipping_vat_minor"),
	CONSTRAINT "orders_total_check" CHECK ("total_minor" = "net_minor" + "shipping_minor" + "vat_minor"),
	CONSTRAINT "orders_expires_at_check" CHECK ("expires_at" = "created_at" + interval '10 minutes'),
	CONSTRAINT "orders_status_timestamps_check" CHECK (CASE "status"
                WHEN 'pending_payment' THEN "paid_at" IS NULL AND "expired_at" IS NULL AND "refunded_at" IS NULL
                WHEN 'confirmed' THEN "paid_at" IS NOT NULL AND "expired_at" IS NULL AND "refunded_at" IS NULL
                WHEN 'expired' THEN "paid_at" IS NULL AND "expired_at" IS NOT NULL AND "refunded_at" IS NULL
                WHEN 'refunded' THEN "paid_at" IS NOT NULL AND "expired_at" IS NULL AND "refunded_at" IS NOT NULL
            END),
	CONSTRAINT "orders_paid_at_check" CHECK ("paid_at" IS NULL OR ("paid_at" >= "created_at" AND "paid_at" < "expires_at")),
	CONSTRAINT "orders_expired_at_check" CHECK ("expired_at" IS NULL OR "expired_at" >= "expires_at"),
	CONSTRAINT "orders_refunded_at_check" CHECK ("refunded_at" IS NULL OR "refunded_at" >= "paid_at")
);
--> statement-breakpoint
CREATE TABLE "payment_attempts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"order_id" uuid NOT NULL,
	"status" "payment_attempt_status" NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" "currency" NOT NULL,
	"provider" text NOT NULL,
	"provider_reference" text,
	"failure_code" text,
	"attempted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_attempts_id_status_key" UNIQUE("id","status"),
	CONSTRAINT "payment_attempts_id_currency_amount_minor_key" UNIQUE("id","currency","amount_minor"),
	CONSTRAINT "payment_attempts_amount_minor_check" CHECK ("amount_minor" >= 0),
	CONSTRAINT "payment_attempts_provider_check" CHECK ("provider" <> ''),
	CONSTRAINT "payment_attempts_failure_code_check" CHECK ("status" = 'failed' OR "failure_code" IS NULL)
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" text PRIMARY KEY,
	"name" text NOT NULL,
	"short_description" text NOT NULL,
	"category" "product_category",
	"in_stock" integer NOT NULL,
	"allow_selling_when_out_of_stock" boolean DEFAULT false NOT NULL,
	"price_gbp_minor" bigint,
	"price_eur_minor" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "products_id_check" CHECK (btrim("id") <> ''),
	CONSTRAINT "products_in_stock_check" CHECK ("allow_selling_when_out_of_stock" OR "in_stock" >= 0),
	CONSTRAINT "products_price_gbp_minor_check" CHECK ("price_gbp_minor" >= 0),
	CONSTRAINT "products_price_eur_minor_check" CHECK ("price_eur_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "refund_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"payment_attempt_id" uuid NOT NULL,
	"payment_status" "payment_attempt_status" DEFAULT 'succeeded'::"payment_attempt_status" NOT NULL,
	"status" "refund_request_status" DEFAULT 'pending'::"refund_request_status" NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processing_started_at" timestamp with time zone,
	"lease_expires_at" timestamp with time zone,
	"lease_token" uuid,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"execution_generation" integer DEFAULT 1 NOT NULL,
	"failure_code" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "refund_requests_id_payment_attempt_id_key" UNIQUE("id","payment_attempt_id"),
	CONSTRAINT "refund_requests_payment_status_check" CHECK ("payment_status" = 'succeeded'),
	CONSTRAINT "refund_requests_attempt_count_check" CHECK ("attempt_count" >= 0),
	CONSTRAINT "refund_requests_execution_generation_check" CHECK ("execution_generation" >= 1),
	CONSTRAINT "refund_requests_status_check" CHECK (CASE "status"
                WHEN 'pending' THEN "completed_at" IS NULL
                WHEN 'processing' THEN "completed_at" IS NULL AND "lease_token" IS NOT NULL
                    AND "lease_expires_at" IS NOT NULL AND "processing_started_at" IS NOT NULL
                WHEN 'succeeded' THEN "completed_at" IS NOT NULL AND "failure_code" IS NULL
                WHEN 'failed' THEN "completed_at" IS NOT NULL AND "failure_code" IS NOT NULL
            END),
	CONSTRAINT "refund_requests_lease_check" CHECK ("lease_expires_at" IS NULL OR "processing_started_at" IS NULL
                OR "lease_expires_at" > "processing_started_at"),
	CONSTRAINT "refund_requests_completed_at_check" CHECK ("completed_at" IS NULL OR "completed_at" >= "requested_at")
);
--> statement-breakpoint
CREATE TABLE "refunds" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"refund_request_id" uuid NOT NULL CONSTRAINT "refunds_refund_request_id_key" UNIQUE,
	"payment_attempt_id" uuid NOT NULL CONSTRAINT "refunds_payment_attempt_id_key" UNIQUE,
	"amount_minor" bigint NOT NULL,
	"currency" "currency" NOT NULL,
	"provider" text NOT NULL,
	"provider_reference" text,
	"completed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refunds_amount_minor_check" CHECK ("amount_minor" >= 0),
	CONSTRAINT "refunds_provider_check" CHECK ("provider" <> '')
);
--> statement-breakpoint
CREATE INDEX "coupon_redemptions_order_id_idx" ON "coupon_redemptions" ("order_id");--> statement-breakpoint
CREATE INDEX "notifications_status_lease_expires_at_idx" ON "notifications" ("status","lease_expires_at","id");--> statement-breakpoint
CREATE INDEX "order_item_discounts_coupon_id_idx" ON "order_item_discounts" ("coupon_id");--> statement-breakpoint
CREATE INDEX "orders_customer_id_created_at_idx" ON "orders" ("customer_id","created_at","id");--> statement-breakpoint
CREATE INDEX "orders_created_at_id_idx" ON "orders" ("created_at","id");--> statement-breakpoint
CREATE INDEX "orders_pending_expiration_idx" ON "orders" ("expires_at","id") WHERE "status" = 'pending_payment';--> statement-breakpoint
CREATE UNIQUE INDEX "payment_attempts_one_success_per_order_idx" ON "payment_attempts" ("order_id") WHERE "status" = 'succeeded';--> statement-breakpoint
CREATE INDEX "payment_attempts_order_id_attempted_at_idx" ON "payment_attempts" ("order_id","attempted_at");--> statement-breakpoint
CREATE INDEX "products_category_idx" ON "products" ("category");--> statement-breakpoint
CREATE UNIQUE INDEX "refund_requests_one_active_per_payment_idx" ON "refund_requests" ("payment_attempt_id") WHERE "status" IN ('pending', 'processing');--> statement-breakpoint
CREATE INDEX "refund_requests_payment_attempt_id_requested_at_idx" ON "refund_requests" ("payment_attempt_id","requested_at");--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_customer_id_customers_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_coupon_id_coupons_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_order_customer_fk" FOREIGN KEY ("order_id","customer_id") REFERENCES "orders"("id","customer_id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "email_deliveries" ADD CONSTRAINT "email_deliveries_notification_id_notifications_id_fkey" FOREIGN KEY ("notification_id") REFERENCES "notifications"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_order_id_orders_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "order_item_discounts" ADD CONSTRAINT "order_item_discounts_order_item_id_order_items_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "order_items"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "order_item_discounts" ADD CONSTRAINT "order_item_discounts_coupon_id_coupons_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_product_id_products_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_currency_fk" FOREIGN KEY ("order_id","currency") REFERENCES "orders"("id","currency") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_id_customers_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_order_amount_fk" FOREIGN KEY ("order_id","currency","amount_minor") REFERENCES "orders"("id","currency","total_minor") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_succeeded_payment_fk" FOREIGN KEY ("payment_attempt_id","payment_status") REFERENCES "payment_attempts"("id","status") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_refund_request_payment_fk" FOREIGN KEY ("refund_request_id","payment_attempt_id") REFERENCES "refund_requests"("id","payment_attempt_id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_amount_fk" FOREIGN KEY ("payment_attempt_id","currency","amount_minor") REFERENCES "payment_attempts"("id","currency","amount_minor") ON DELETE RESTRICT;