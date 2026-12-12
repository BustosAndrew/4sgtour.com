import { createClient } from "@/lib/supabase/server"
import { getUserType } from "@/lib/supabase/get-user-type"
import { type NextRequest, NextResponse } from "next/server"
import { diffLocalizedFields } from "@/lib/translation-dirty"
import { toCancellationSchedule } from "@/lib/cancellation-policy"
import { toCardFeePercent, toSurchargePercent } from "@/lib/booking-price"
import { proRecommendedRegionFromBody } from "@/lib/pro-recommended"
import { TRIP_LAYOUT_ARRAY_FIELDS, tripLayoutColumnsFromBody } from "@/lib/trip-layout"
import { saveItineraryDays } from "@/lib/trip-itinerary-server"

// Base names of the trip columns that carry translations. Used to report
// which fields an admin actually changed so the translate route can redo
// just those instead of the whole record.
const TRANSLATABLE_TRIP_FIELDS = [
  "title",
  "description",
  "location",
  "refund_policy",
  "overview_content",
  "highlights",
  ...TRIP_LAYOUT_ARRAY_FIELDS,
]

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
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

  const body = await request.json()

  // Build update object - only include localized fields if they were explicitly sent
  // This allows auto-translate to fill in missing translations without being overwritten
  const updateData: Record<string, any> = {
    title: body.title,
    description: body.description,
    refund_policy: body.refund_policy || null,
    location: body.location,
    continent: body.continent,
    price_regular: body.price_regular,
    max_guests: body.max_guests,
    max_nights: body.max_nights || body.max_days,
    min_nights: body.min_nights || body.min_days || 1,
    min_days_advance: body.min_days_advance,
    highlights: body.highlights,
    overview_content: body.overview_content,
    courses_photo_url: body.courses_photo_url,
    room_photo_url: body.room_photo_url,
    show_from_price: body.show_from_price ?? false,
    deposit_percentage: body.deposit_percentage ?? 30,
    updated_at: new Date().toISOString(),
  }
  // Only when sent, so a caller that doesn't know the field leaves it alone.
  if ("cancellation_schedule" in body) {
    updateData.cancellation_schedule = toCancellationSchedule(body.cancellation_schedule)
  }
  if ("single_occupancy_surcharge" in body) {
    updateData.single_occupancy_surcharge = toSurchargePercent(body.single_occupancy_surcharge)
  }
  if ("credit_card_fee_percent" in body) {
    updateData.credit_card_fee_percent = toCardFeePercent(body.credit_card_fee_percent)
  }
  // Pro-Recommended page section (migration 064); null takes it off the page.
  const proRegion = proRecommendedRegionFromBody(body.pro_recommended_region)
  if (proRegion !== undefined) updateData.pro_recommended_region = proRegion

  // Only update Korean fields if they were explicitly provided in the request
  if ('title_ko' in body) updateData.title_ko = body.title_ko
  if ('description_ko' in body) updateData.description_ko = body.description_ko
  if ('refund_policy_ko' in body) updateData.refund_policy_ko = body.refund_policy_ko
  if ('location_ko' in body) updateData.location_ko = body.location_ko
  if ('highlights_ko' in body) updateData.highlights_ko = body.highlights_ko
  if ('overview_content_ko' in body) updateData.overview_content_ko = body.overview_content_ko

  // Only update German fields if they were explicitly provided in the request.
  // The admin edit form lets users type German directly and the translate
  // dialog writes _de fields too. Without these passthroughs the PATCH would
  // silently discard any German content the admin entered.
  if ('title_de' in body) updateData.title_de = body.title_de
  if ('description_de' in body) updateData.description_de = body.description_de
  if ('refund_policy_de' in body) updateData.refund_policy_de = body.refund_policy_de
  if ('location_de' in body) updateData.location_de = body.location_de
  if ('highlights_de' in body) updateData.highlights_de = body.highlights_de
  if ('overview_content_de' in body) updateData.overview_content_de = body.overview_content_de

  // Structured overview (migration 065) — only the fields that were sent.
  Object.assign(updateData, tripLayoutColumnsFromBody(body))

  // Read the stored row before writing so we can tell the client which
  // translatable fields actually changed, and in which language. The edit
  // form hands that back to the translate route, which then redoes only
  // the fields whose source text moved — a save that only touched a price
  // costs no AI calls at all.
  const { data: storedTrip } = await supabase
    .from("trips")
    .select(
      TRANSLATABLE_TRIP_FIELDS.flatMap((field) => [
        field,
        `${field}_ko`,
        `${field}_de`,
      ]).join(", "),
    )
    .eq("id", id)
    .single()

  const changedFields = diffLocalizedFields(
    storedTrip as Record<string, any> | null,
    updateData,
    TRANSLATABLE_TRIP_FIELDS,
  )

  const { error } = await supabase
    .from("trips")
    .update(updateData)
    .eq("id", id)

  if (error) {
    console.error("[v0] Error updating trip:", error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  if (body.packages) {
    // Update packages in place rather than deleting and re-inserting them.
    // Re-inserting gave every package a new id on each Save, which
    //  - nulled stripe_bookings.package_id (ON DELETE SET NULL) for every
    //    existing booking on the trip, and
    //  - made checkout fail with "Package not found" for any customer who
    //    had the trip or booking page open while an admin saved.
    const { data: existingRows } = await supabase
      .from("packages")
      .select("id")
      .eq("trip_id", id)
    const existingIds = new Set((existingRows || []).map((p: any) => p.id))

    // Filter out packages with empty names
    const validPackages = body.packages.filter((pkg: any) => pkg.name?.trim())

    // Carry through any localized name/description fields the form submits,
    // or every Korean/German package translation is wiped on Save.
    const toRow = (pkg: any) => ({
      trip_id: id,
      name: pkg.name,
      name_ko: pkg.name_ko || null,
      name_de: pkg.name_de || null,
      description: pkg.description || null,
      description_ko: pkg.description_ko || null,
      description_de: pkg.description_de || null,
      price: pkg.price || 0,
      price_per_extra_night: pkg.price_per_extra_night || null,
      availability: pkg.availability || "unlimited",
      quantity: pkg.availability === "limited" ? pkg.quantity : null,
      participants_per_booking: pkg.participants_per_booking || 1,
    })

    // The edit form sends the real id for packages loaded from the DB and a
    // placeholder ("premium", "upgrade") for ones added in the form.
    const keptIds = new Set<string>()
    const packagesToInsert: any[] = []
    for (const pkg of validPackages) {
      if (pkg.id && existingIds.has(pkg.id)) {
        keptIds.add(pkg.id)
        const { error: pkgError } = await supabase
          .from("packages")
          .update(toRow(pkg))
          .eq("id", pkg.id)
        if (pkgError) {
          console.error("[v0] Error updating package:", pkg.id, pkgError)
        }
      } else {
        packagesToInsert.push(toRow(pkg))
      }
    }

    if (packagesToInsert.length > 0) {
      const { error: pkgError } = await supabase
        .from("packages")
        .insert(packagesToInsert)
      if (pkgError) {
        console.error("[v0] Error inserting packages:", pkgError)
      }
    }

    // Only delete packages the admin actually removed. Done last so a
    // failed update/insert never leaves the trip with no packages.
    const removedIds = [...existingIds].filter((pkgId) => !keptIds.has(pkgId))
    if (removedIds.length > 0) {
      const { error: pkgError } = await supabase
        .from("packages")
        .delete()
        .in("id", removedIds)
      if (pkgError) {
        console.error("[v0] Error deleting removed packages:", pkgError)
      }
    }
  }

  if (body.add_ons) {
    // Delete existing add-ons
    await supabase.from("add_ons").delete().eq("trip_id", id)

    // Insert new add-ons (filter out ones with empty names)
    const validAddOns = body.add_ons.filter((addOn: any) => addOn.name?.trim())
    if (validAddOns.length > 0) {
      const addOnsToInsert = validAddOns.map((addOn: any) => ({
        trip_id: id,
        name: addOn.name,
        name_ko: addOn.name_ko || null,
        name_de: addOn.name_de || null,
        description: addOn.description || null,
        description_ko: addOn.description_ko || null,
        description_de: addOn.description_de || null,
        price: addOn.price || 0,
        price_type: addOn.price_type || "per_participant",
        availability: addOn.availability || "unlimited",
        quantity: addOn.availability === "limited" ? addOn.quantity : null,
      }))

      const { error: addOnError } = await supabase
        .from("add_ons")
        .insert(addOnsToInsert)
      if (addOnError) {
        console.error("Error updating add-ons:", addOnError)
      }
    }
  }

  if (body.golf_courses) {
    await supabase.from("trip_golf_courses").delete().eq("trip_id", id)

    const validCourses = body.golf_courses.filter((course: any) =>
      course.course_name?.trim(),
    )
    if (validCourses.length > 0) {
      const coursesToInsert = validCourses.map((course: any) => ({
        trip_id: id,
        course_name: course.course_name,
        course_name_ko: course.course_name_ko || null,
        course_name_de: course.course_name_de || null,
        description: course.description || null,
        description_ko: course.description_ko || null,
        description_de: course.description_de || null,
        max_rounds: course.max_rounds || 5,
        num_holes: course.num_holes || 18,
      }))

      const { error: courseError } = await supabase
        .from("trip_golf_courses")
        .insert(coursesToInsert)
      if (courseError) {
        console.error("Error updating golf courses:", courseError)
      }
    }
  }

  if (body.meal_options) {
    await supabase.from("trip_meal_options").delete().eq("trip_id", id)

    const validMeals = body.meal_options.filter((meal: any) =>
      meal.name?.trim(),
    )
    if (validMeals.length > 0) {
      const mealsToInsert = validMeals.map((meal: any) => ({
        trip_id: id,
        name: meal.name,
        name_ko: meal.name_ko || null,
        name_de: meal.name_de || null,
        description: meal.description || null,
        description_ko: meal.description_ko || null,
        description_de: meal.description_de || null,
        is_included: meal.is_included || false,
      }))

      const { error: mealError } = await supabase
        .from("trip_meal_options")
        .insert(mealsToInsert)
      if (mealError) {
        console.error("Error updating meal options:", mealError)
      }
    }
  }

  if (body.transportation_options) {
    await supabase
      .from("trip_transportation_options")
      .delete()
      .eq("trip_id", id)

    const validTransport = body.transportation_options.filter(
      (transport: any) => transport.name?.trim(),
    )
    if (validTransport.length > 0) {
      const transportToInsert = validTransport.map(
        (transport: any) => ({
          trip_id: id,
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
        .insert(transportToInsert)
      if (transportError) {
        console.error("Error updating transportation options:", transportError)
      }
    }
  }

  if (body.service_options) {
    await supabase.from("trip_service_options").delete().eq("trip_id", id)

    const validServices = body.service_options.filter((service: any) =>
      service.name?.trim(),
    )

    if (validServices.length > 0) {
      const servicesToInsert = validServices.map((service: any) => ({
        trip_id: id,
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
        .insert(servicesToInsert)

      if (serviceError) {
        console.error("Error updating service options:", serviceError)
      }
    }
  }

  if (Array.isArray(body.itinerary_days)) {
    await saveItineraryDays(supabase, id, body.itinerary_days)
  }

  if (Array.isArray(body.course_images)) {
    await supabase.from("trip_images").delete().eq("trip_id", id)

    const coursePhotosData = body.course_images
      .slice(0, 5)
      .filter((url: string) => url && url.trim())
      .map((url: string, idx: number) => ({
        trip_id: id,
        image_url: url,
        display_order: idx,
      }))

    if (coursePhotosData.length > 0) {
      const { error: photosError } = await supabase
        .from("trip_images")
        .insert(coursePhotosData)

      if (photosError) {
        console.error("Error updating course photos:", photosError)
      }
    }
  }

  // This route never calls the AI itself. It reports which translatable
  // fields changed and lets the caller decide: the edit form follows a
  // save with a translate run scoped to exactly these fields, and the
  // "Translate" dialog can still be run manually at any time.
  return NextResponse.json({ success: true, changedFields })
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  if (!id || id === "undefined") {
    return NextResponse.json({ error: "Invalid trip id" }, { status: 400 })
  }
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

  // Cancel any pending future payments for this trip before deleting
  // This marks bookings as cancelled and prevents remaining balance from being charged
  const { data: bookingsToCancel, error: fetchBookingsError } = await supabase
    .from("stripe_bookings")
    .select("id, customer_name, customer_email, remaining_balance")
    .eq("trip_id", id)
    .eq("remaining_balance_charged", false)
    .gt("remaining_balance", 0)

  if (fetchBookingsError) {
    console.error("[v0] Error fetching bookings to cancel:", fetchBookingsError)
  }

  if (bookingsToCancel && bookingsToCancel.length > 0) {
    console.log(`[v0] Cancelling ${bookingsToCancel.length} pending payments for deleted trip ${id}`)
    
    // Update all bookings for this trip to prevent future charges
    const { error: updateError } = await supabase
      .from("stripe_bookings")
      .update({
        status: "cancelled",
        remaining_balance_charged: true,
        updated_at: new Date().toISOString(),
      })
      .eq("trip_id", id)
      .eq("remaining_balance_charged", false)

    if (updateError) {
      console.error("[v0] Error cancelling bookings:", updateError)
    } else {
      console.log(`[v0] Successfully cancelled pending payments for trip ${id}`)
    }
  }

  // Delete the trip by primary key id (related records cascade via foreign keys)
  const { error } = await supabase.from("trips").delete().eq("id", id)

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ success: true })
}
