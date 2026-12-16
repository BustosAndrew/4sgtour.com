export type UserType = 'regular' | 'admin'

export type RoomType = 'single' | 'double'

export type BookingStatus = 'pending' | 'confirmed' | 'cancelled'

export interface Profile {
  id: string
  email: string
  display_name: string | null
  user_type: UserType
  created_at: string
  updated_at: string
}

export interface Destination {
  id: string
  name: string
  slug: string
  description: string | null
  continent: string
  country: string
  image_url: string | null
  created_at: string
  updated_at: string
}

export interface Trip {
  id: string
  destination_id: string | null
  title: string
  slug: string
  description: string | null
  location: string
  price_regular: number
  max_guests: number
  max_days: number | null
  min_days: number
  min_days_advance: number
  highlights: string[] | null
  overview_content: string | null
  refund_policy: string | null
  continent: string | null
  courses_photo_url: string | null
  room_photo_url: string | null
  show_from_price: boolean
  is_custom: boolean
  deposit_percentage: number | null
  /** Fee schedule from the cancellation policy. Migration 060. */
  cancellation_schedule: 'standard' | 'western_us'
  /** Percent added per single-room traveler (default 12). Migration 061. */
  single_occupancy_surcharge: number
  /** Percent added to credit card payments (0 = none). Migration 062. */
  credit_card_fee_percent: number
  /**
   * Section of the Pro-Recommended page the trip is listed in; null = not
   * listed. Migrations 064, 066 (4sgtour.com only).
   */
  pro_recommended_region: ProRecommendedRegion | null
  /**
   * The trip page's structured overview, laid out like a tournament event
   * (migration 065). Empty → the page falls back to overview_content /
   * description. Each has _ko / _de translations.
   */
  overview_intro: string[] | null
  trip_includes: string[] | null
  trip_excludes: string[] | null
  created_at: string
  updated_at: string
}

/** One day of a trip's Travel Itinerary. Migration 065. */
export interface TripItineraryDay {
  id: string
  trip_id: string
  display_order: number
  title: string
  title_ko: string | null
  title_de: string | null
  content: string | null
  content_ko: string | null
  content_de: string | null
  created_at: string
  updated_at: string
}

export type ProRecommendedRegion = 'europe' | 'americas' | 'asia'

export interface TripImage {
  id: string
  trip_id: string
  image_url: string
  display_order: number
  created_at: string
}

export interface Booking {
  id: string
  user_id: string
  trip_id: string
  start_date: string
  end_date: string
  num_guests: number
  room_type: RoomType
  selected_courses: Array<{ name: string; price: number }>
  num_rounds: number
  includes_breakfast: boolean
  includes_transport: boolean
  additional_requests: string | null
  total_price: number
  status: BookingStatus
  created_at: string
  updated_at: string
}

export interface Favorite {
  id: string
  user_id: string
  trip_id: string
  created_at: string
}

export interface Package {
  id: string
  trip_id: string
  name: string
  description: string | null
  price: number
  availability: string
  quantity: number | null
  participants_per_booking: number
  created_at: string
  updated_at: string
}

export interface AddOn {
  id: string
  trip_id: string
  name: string
  description: string | null
  price: number
  price_type: 'per_participant' | 'per_booking'
  availability: string
  quantity: number | null
  created_at: string
  updated_at: string
}

export interface Inquiry {
  id: string
  /** Origin site, e.g. https://4sgtour.de. Null for rows predating migration 053. */
  site_url: string | null
  trip_id: string | null
  /** Tournament ticket requests: the event asked about. Migration 059. */
  tournament_event_id: string | null
  inquiry_type: 'trip' | 'tournament' | null
  participants: number | null
  trip_title: string
  customer_name: string
  customer_email: string
  customer_phone: string | null
  package_name: string | null
  start_date: string | null
  end_date: string | null
  add_ons: string[] | null
  rounds: number
  additional_requests: string | null
  total_price: number
  status: 'pending' | 'contacted' | 'converted' | 'cancelled'
  guests: Array<{
    name: string
    phone: string
    occupancy: 'single' | 'double'
  }> | null
  payment_link: string | null
  stripe_session_id: string | null
  payment_link_sent_at: string | null
  is_custom_package: boolean | null
  custom_package_description: string | null
  deposit_percentage: number | null
  remainder_due_date: string | null
  /**
   * Custom packages: how the remaining balance is collected, chosen by the
   * admin. Null (rows before migration 058) behaves as 'pay_link'.
   */
  balance_flow: 'auto_charge' | 'pay_link' | null
  payment_reminder_sent_at: string | null
  created_at: string
  updated_at: string
}

export interface StripeBooking {
  id: string
  /** Origin site, e.g. https://4sgtour.de. Null for rows predating migration 053. */
  site_url: string | null
  trip_id: string | null
  package_id: string | null
  /** Custom-package inquiry this payment belongs to. Migration 058. */
  inquiry_id: string | null
  user_id: string | null
  stripe_checkout_session_id: string | null
  stripe_payment_intent_id: string | null
  customer_name: string
  customer_email: string
  customer_phone: string | null
  payment_method: 'card' | 'us_bank_account' | 'sms_link' | null
  deposit_amount: number
  processing_fee: number
  total_paid: number
  total_package_price: number
  total_price: number
  trip_title: string | null
  booking_details: Record<string, unknown> | null
  status:
    | 'pending'
    | 'confirmed'
    | 'completed'
    | 'failed'
    | 'refunded'
    | 'expired'
    | 'cancelled'
  trip_start_date: string | null
  remaining_balance: number
  auto_charge_date: string | null
  stripe_customer_id: string | null
  stripe_payment_method_id: string | null
  remaining_balance_charged: boolean
  remaining_balance_charged_at: string | null
  remaining_balance_payment_intent_id: string | null
  /** Declined remaining-balance charges so far (cron retries up to 3). Migration 059. */
  charge_attempts: number
  last_charge_error: string | null
  deposit_percentage: number | null
  remainder_due_date: string | null
  remainder_payment_link: string | null
  payment_reminder_sent_at: string | null
  /** Cancellation, frozen when it happened (migration 060). */
  cancelled_at: string | null
  cancelled_by: 'customer' | 'admin' | null
  cancellation_reason: string | null
  cancellation_schedule: 'standard' | 'western_us' | null
  cancellation_fee_percent: number | null
  cancellation_fee: number | null
  /** Paid toward the trip price at cancellation, excluding card fees. */
  cancellation_paid_amount: number | null
  /** Paid − fee (floored at 0), before the 8% card refund fee. */
  cancellation_refund_due: number | null
  /** Refund the admin issued; 0 = closed with no refund. */
  refund_amount: number | null
  refunded_at: string | null
  stripe_refund_ids: string[] | null
  created_at: string
  updated_at: string
}

/** Bearer token for third-party read access to /api/v1/*. Migration 054. */
export interface ApiKey {
  id: string
  name: string
  /** First characters of the key, for display only — the rest is unrecoverable. */
  key_prefix: string
  /** SHA-256 hex digest of the full key. Never sent to the client. */
  key_hash: string
  created_by: string | null
  created_at: string
  last_used_at: string | null
  /** Non-null once revoked; every request using the key is then rejected. */
  revoked_at: string | null
  /**
   * Whether this key may pass `include_custom=true` and receive custom
   * (private, per-customer) trips. Migration 055; defaults to false.
   */
  allow_custom_trips: boolean
}

/** An api_keys row minus the secret material, safe to send to the admin UI. */
export type ApiKeySummary = Omit<ApiKey, 'key_hash'>

/** A homepage video (files in Vercel Blob), Admin → Videos. Migration 063. */
export interface HomeVideo {
  id: string
  /** 'featured': the single large video; 'journey': the row beneath it. */
  section: 'featured' | 'journey'
  position: number
  video_url: string
  poster_url: string | null
  /** Admin-facing name, usually the uploaded file's; not shown publicly. */
  label: string | null
  created_at: string
  created_by: string | null
}
