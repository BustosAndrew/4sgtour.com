import { createClient } from "@/lib/supabase/server"
import { NextResponse } from "next/server"
import { getUserType } from "@/lib/supabase/get-user-type"
import { toCancellationSchedule } from "@/lib/cancellation-policy"
import { toCardFeePercent, toSurchargePercent } from "@/lib/booking-price"
import { getDefaultCardFeePercent } from "@/lib/card-fee-settings"
import { proRecommendedRegionFromBody } from "@/lib/pro-recommended"
import { tripLayoutColumnsFromBody } from "@/lib/trip-layout"
import { saveItineraryDays } from "@/lib/trip-itinerary-server"

export async function POST(request: Request) {
  const supabase = await createClient()

  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const userType = await getUserType()

  if (userType !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }

  try {
    const body = await request.json()
    const {
      title,
      description,
      refund_policy,
      overview_content,
      location,
      continent,
      price_regular,
      max_guests,
      max_days,
      min_days_advance,
      courses_photo_url,
      course_images,
      room_photo_url,
      highlights,
      // Korean translations
      title_ko,
      description_ko,
      refund_policy_ko,
      overview_content_ko,
      location_ko,
      highlights_ko,
      // German translations
      title_de,
      description_de,
      refund_policy_de,
      overview_content_de,
      location_de,
      highlights_de,
      packages,
      golfCourses,
      mealOptions,
      transportationOptions,
      serviceOptions,
    } = body

    const baseSlug = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "")

    // Add timestamp to ensure uniqueness
    const slug = `${baseSlug}-${Date.now()}`

    // Build insert data - only include Korean fields if explicitly provided
    // German fields are auto-translated and should not be set manually
    const insertData: Record<string, any> = {
      title,
      description,
      refund_policy: refund_policy || null,
      overview_content: overview_content || null,
      location,
      continent,
      slug,
      price_regular: price_regular || 0,
      max_guests: max_guests || 20,
      max_nights: body.max_nights || max_days || null,
      min_nights: body.min_nights || body.min_days || 1,
      min_days_advance: min_days_advance || 0,
      courses_photo_url,
      room_photo_url,
      highlights: highlights || [],
      show_from_price: body.show_from_price || false,
      deposit_percentage: body.deposit_percentage ?? 30,
      single_occupancy_surcharge: toSurchargePercent(body.single_occupancy_surcharge),
      cancellation_schedule: toCancellationSchedule(body.cancellation_schedule),
      // The form sends the trip's own fee; without one, the site default.
      credit_card_fee_percent: toCardFeePercent(
        body.credit_card_fee_percent,
        await getDefaultCardFeePercent(supabase),
      ),
      is_payment_link_trip: false,
    }
    // Pro-Recommended page section (migration 064); null = not listed, the
    // column default, so only a listed trip sends it.
    const proRegion = proRecommendedRegionFromBody(body.pro_recommended_region)
    if (proRegion) insertData.pro_recommended_region = proRegion

    // Only include Korean fields if they were explicitly provided
    if (title_ko) insertData.title_ko = title_ko
    if (description_ko) insertData.description_ko = description_ko
    if (refund_policy_ko) insertData.refund_policy_ko = refund_policy_ko
    if (overview_content_ko) insertData.overview_content_ko = overview_content_ko
    if (location_ko) insertData.location_ko = location_ko
    if (highlights_ko && highlights_ko.length > 0) insertData.highlights_ko = highlights_ko

    // German is always auto-translated, don't set from form

    // Structured overview (migration 065): intro, included / not included.
    Object.assign(insertData, tripLayoutColumnsFromBody(body))

    const { data: tripData, error: tripError } = await supabase
      .from("trips")
      .insert(insertData)
      .select()
      .single()

    if (tripError) {
      console.error("[v0] Error creating trip:", tripError.message)
      throw tripError
    }

    if (packages && packages.length > 0) {
      const packagesData = packages.map((pkg: any) => ({
        trip_id: tripData.id,
        name: pkg.name,
        description: pkg.description || null,
        price: pkg.price,
        price_per_extra_night: pkg.price_per_extra_night || null,
        availability: pkg.availability,
        quantity: pkg.quantity,
        participants_per_booking: pkg.participants_per_booking,
      }))

      const { error: packagesError } = await supabase
        .from("packages")
        .insert(packagesData)

      if (packagesError) {
        console.error("[v0] Error creating packages:", packagesError)
      }
    }

    if (golfCourses && golfCourses.length > 0) {
      const golfCoursesData = golfCourses.map((course: any) => ({
        trip_id: tripData.id,
        course_name: course.course_name,
        course_name_ko: course.course_name_ko || null,
        course_name_de: course.course_name_de || null,
        max_rounds: Number(course.max_rounds),
        num_holes: Number(course.num_holes) || 18,
        description: course.description || null,
        description_ko: course.description_ko || null,
        description_de: course.description_de || null,
      }))

      const { error: golfCoursesError } = await supabase
        .from("trip_golf_courses")
        .insert(golfCoursesData)

      if (golfCoursesError) {
        console.error("[v0] Error creating golf courses:", golfCoursesError)
      }
    }

    if (course_images && course_images.length > 0) {
      const coursePhotosData = course_images
        .slice(0, 5)
        .filter((url: string) => url && url.trim())
        .map((url: string, idx: number) => ({
          trip_id: tripData.id,
          image_url: url,
          display_order: idx,
        }))

      if (coursePhotosData.length > 0) {
        const { error: photosError } = await supabase
          .from("trip_images")
          .insert(coursePhotosData)

        if (photosError) {
          console.error("[v0] Error creating course photos:", photosError)
        }
      }
    }

    if (mealOptions && mealOptions.length > 0) {
      const mealOptionsData = mealOptions.map((meal: any) => ({
        trip_id: tripData.id,
        name: meal.name,
        name_ko: meal.name_ko || null,
        name_de: meal.name_de || null,
        description: meal.description || null,
        description_ko: meal.description_ko || null,
        description_de: meal.description_de || null,
        is_included: meal.is_included || false,
      }))

      const { error: mealsError } = await supabase
        .from("trip_meal_options")
        .insert(mealOptionsData)

      if (mealsError) {
        console.error("[v0] Error creating meal options:", mealsError)
      }
    }

    if (transportationOptions && transportationOptions.length > 0) {
      const transportOptionsData = transportationOptions.map(
        (transport: any) => ({
          trip_id: tripData.id,
          name: transport.name,
          name_ko: transport.name_ko || null,
          name_de: transport.name_de || null,
          description: transport.description || null,
          description_ko: transport.description_ko || null,
          description_de: transport.description_de || null,
          is_included: transport.is_included || false,
        }),
      )

      const { error: transportError } = await supabase
        .from("trip_transportation_options")
        .insert(transportOptionsData)

      if (transportError) {
        console.error(
          "[v0] Error creating transportation options:",
          transportError,
        )
      }
    }

    if (serviceOptions && serviceOptions.length > 0) {
      const serviceOptionsData = serviceOptions.map((service: any) => ({
        trip_id: tripData.id,
        name: service.name,
        name_ko: service.name_ko || null,
        name_de: service.name_de || null,
        description: service.description || null,
        description_ko: service.description_ko || null,
        description_de: service.description_de || null,
        is_included: service.is_included || false,
      }))

      const { error: serviceError } = await supabase
        .from("trip_service_options")
        .insert(serviceOptionsData)

      if (serviceError) {
        console.error("[v0] Error creating service options:", serviceError)
      }
    }

    if (Array.isArray(body.itinerary_days)) {
      await saveItineraryDays(supabase, tripData.id, body.itinerary_days)
    }

    // Translation is now triggered exclusively from the admin "Translate" dialog
    // (POST /api/admin/translate-trip/[id]). We intentionally do NOT auto-translate
    // on create or update — admins must explicitly run translation per trip.

    return NextResponse.json(tripData, { status: 201 })
  } catch (error) {
    console.error("[v0] Error creating trip:", error)
    return NextResponse.json(
      { error: "Failed to create trip" },
      { status: 500 },
    )
  }
}
