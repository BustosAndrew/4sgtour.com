import { NextResponse } from 'next/server'
import type { User } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { getUserType } from '@/lib/supabase/get-user-type'

type ServerClient = Awaited<ReturnType<typeof createClient>>

/**
 * For /api/admin/* route handlers: the cookie-bound client and user when the
 * caller is an admin, otherwise the 401 / 403 response to return.
 */
export async function requireAdminApi(): Promise<
  { supabase: ServerClient; user: User } | { error: NextResponse }
> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return {
      error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
    }
  }
  if ((await getUserType()) !== 'admin') {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  return { supabase, user }
}
