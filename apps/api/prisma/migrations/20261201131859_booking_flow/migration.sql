-- CreateEnum
CREATE TYPE "BookingStatus" AS ENUM ('DRAFT', 'PAYMENT_PENDING', 'UNDER_REVIEW', 'CONFIRMED', 'DECLINED', 'CANCELLED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "HealthReview" AS ENUM ('NOT_NEEDED', 'PENDING', 'CLEARED', 'NOT_SUITABLE');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "OrderStatus" ADD VALUE 'ON_HOLD';
ALTER TYPE "OrderStatus" ADD VALUE 'REFUNDED';

-- AlterTable
ALTER TABLE "class_timings" ADD COLUMN     "starts_on" DATE;

-- AlterTable
ALTER TABLE "consent_forms" ADD COLUMN     "data_processing_ack" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "health_review" "HealthReview",
ADD COLUMN     "health_review_note" TEXT,
ADD COLUMN     "health_reviewed_at" TIMESTAMP(3),
ADD COLUMN     "health_reviewed_by" UUID,
ADD COLUMN     "signature_evidence" JSONB,
ADD COLUMN     "signed_at" TIMESTAMP(3),
ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'DESK';

-- AlterTable
ALTER TABLE "course_plans" ADD COLUMN     "deposit_paise" BIGINT;

-- AlterTable
ALTER TABLE "courses" ADD COLUMN     "min_age" INTEGER,
ADD COLUMN     "requires_certificate" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "payment_orders" ADD COLUMN     "booking_id" UUID;

-- CreateTable
CREATE TABLE "bookings" (
    "id" UUID NOT NULL,
    "booking_no" TEXT NOT NULL,
    "account_id" UUID NOT NULL,
    "course_plan_id" UUID NOT NULL,
    "class_timing_id" UUID,
    "mode" TEXT NOT NULL DEFAULT 'STUDIO',
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "status" "BookingStatus" NOT NULL DEFAULT 'DRAFT',
    "fee_paise" BIGINT,
    "amount_due_paise" BIGINT,
    "is_deposit" BOOLEAN NOT NULL DEFAULT false,
    "hold_expires_at" TIMESTAMP(3),
    "details" JSONB,
    "consent" JSONB,
    "training_answers" JSONB,
    "review_reasons" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "review_note" TEXT,
    "student_message" TEXT,
    "info_requested_at" TIMESTAMP(3),
    "student_reply" TEXT,
    "replied_at" TIMESTAMP(3),
    "review_started_at" TIMESTAMP(3),
    "offer" JSONB,
    "reviewed_by" UUID,
    "reviewed_at" TIMESTAMP(3),
    "review_reminded_at" TIMESTAMP(3),
    "review_escalated_at" TIMESTAMP(3),
    "lead_id" UUID,
    "payment_order_id" UUID,
    "student_id" UUID,
    "enrollment_id" UUID,
    "consent_form_id" UUID,
    "confirmed_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bookings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "booking_documents" (
    "id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "file_key" TEXT NOT NULL,
    "file_name" TEXT,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "booking_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "bookings_booking_no_key" ON "bookings"("booking_no");

-- CreateIndex
CREATE UNIQUE INDEX "bookings_payment_order_id_key" ON "bookings"("payment_order_id");

-- CreateIndex
CREATE UNIQUE INDEX "bookings_enrollment_id_key" ON "bookings"("enrollment_id");

-- CreateIndex
CREATE UNIQUE INDEX "bookings_consent_form_id_key" ON "bookings"("consent_form_id");

-- CreateIndex
CREATE INDEX "bookings_account_id_created_at_idx" ON "bookings"("account_id", "created_at");

-- CreateIndex
CREATE INDEX "bookings_status_created_at_idx" ON "bookings"("status", "created_at");

-- CreateIndex
CREATE INDEX "bookings_class_timing_id_status_idx" ON "bookings"("class_timing_id", "status");

-- CreateIndex
CREATE INDEX "booking_documents_booking_id_idx" ON "booking_documents"("booking_id");

-- CreateIndex
CREATE INDEX "payment_orders_booking_id_idx" ON "payment_orders"("booking_id");

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "customer_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_course_plan_id_fkey" FOREIGN KEY ("course_plan_id") REFERENCES "course_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_class_timing_id_fkey" FOREIGN KEY ("class_timing_id") REFERENCES "class_timings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_documents" ADD CONSTRAINT "booking_documents_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
