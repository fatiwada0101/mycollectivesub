import { NextResponse } from 'next/server.js';
import { supabaseAdmin } from '@/lib/supabase-server.js';
import { validateUserAuth, userUnauthorizedResponse } from '@/lib/user-auth.js';
import {
  UUID_RE,
  authenticateOperatorRequest,
  ensureOperatorProfile,
} from '@/lib/operator-routers.js';

const reply = (body, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(request) {
  try {
    const user = await validateUserAuth(request);
    if (!user) return userUnauthorizedResponse('Sign in to view your locations.');

    const { data, error } = await supabaseAdmin
      .from('locations')
      .select('id, name, address, latitude, longitude, coverage_radius_meters, contact_phone, is_active, created_at')
      .eq('owner_id', user.id)
      .order('created_at', { ascending: true });

    if (error) throw error;
    return reply({ success: true, locations: data || [] });
  } catch (err) {
    return reply({ success: false, error: err.message || 'Could not load locations.' }, 500);
  }
}

export async function POST(request) {
  try {
    const { user, error: authErr } = await authenticateOperatorRequest(request);
    if (!user) return userUnauthorizedResponse(authErr);

    const body = await request.json().catch(() => ({}));
    const name = String(body.name || '').trim().slice(0, 100);
    const address = String(body.address || '').trim().slice(0, 200) || null;
    const parsedLat = parseFloat(body.latitude);
    const parsedLng = parseFloat(body.longitude);
    const radius = Math.max(20, Math.min(50000, parseInt(body.coverage_radius_meters, 10) || 150));

    if (!name) return reply({ success: false, error: 'Location name is required.' }, 400);
    if (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLng) || parsedLat < -90 || parsedLat > 90 || parsedLng < -180 || parsedLng > 180) {
      return reply({ success: false, error: 'Valid latitude and longitude coordinates are required.' }, 400);
    }

    await ensureOperatorProfile(user);

    const { data, error } = await supabaseAdmin
      .from('locations')
      .insert({
        owner_id: user.id,
        name,
        address,
        latitude: parsedLat,
        longitude: parsedLng,
        coverage_radius_meters: radius,
        contact_phone: body.contact_phone ? String(body.contact_phone).trim().slice(0, 40) : null,
        is_active: true,
      })
      .select('id, name, address, latitude, longitude, coverage_radius_meters, contact_phone, is_active, created_at')
      .single();

    if (error) throw error;
    return reply({ success: true, location: data }, 201);
  } catch (err) {
    return reply({ success: false, error: err.message || 'Could not create location.' }, 500);
  }
}

export async function PUT(request) {
  try {
    const { user, error: authErr } = await authenticateOperatorRequest(request);
    if (!user) return userUnauthorizedResponse(authErr);

    const body = await request.json().catch(() => ({}));
    const id = String(body.id || '').trim();
    if (!UUID_RE.test(id)) return reply({ success: false, error: 'Valid location ID is required.' }, 400);

    const updates = { updated_at: new Date().toISOString() };
    if (body.name !== undefined) {
      const name = String(body.name || '').trim().slice(0, 100);
      if (!name) return reply({ success: false, error: 'Location name cannot be empty.' }, 400);
      updates.name = name;
    }
    if (body.address !== undefined) updates.address = String(body.address || '').trim().slice(0, 200) || null;
    if (body.latitude !== undefined && Number.isFinite(parseFloat(body.latitude))) updates.latitude = parseFloat(body.latitude);
    if (body.longitude !== undefined && Number.isFinite(parseFloat(body.longitude))) updates.longitude = parseFloat(body.longitude);
    if (body.coverage_radius_meters !== undefined) updates.coverage_radius_meters = Math.max(20, Math.min(50000, parseInt(body.coverage_radius_meters, 10) || 150));
    if (body.is_active !== undefined) updates.is_active = Boolean(body.is_active);

    const { data, error } = await supabaseAdmin
      .from('locations')
      .update(updates)
      .eq('id', id)
      .eq('owner_id', user.id)
      .select('id, name, address, latitude, longitude, coverage_radius_meters, contact_phone, is_active, created_at')
      .maybeSingle();

    if (error) throw error;
    if (!data) return reply({ success: false, error: 'Location not found on your account.' }, 404);
    return reply({ success: true, location: data });
  } catch (err) {
    return reply({ success: false, error: err.message || 'Could not update location.' }, 500);
  }
}

export async function DELETE(request) {
  try {
    const { user, error: authErr } = await authenticateOperatorRequest(request);
    if (!user) return userUnauthorizedResponse(authErr);

    const id = String(new URL(request.url).searchParams.get('id') || '').trim();
    if (!UUID_RE.test(id)) return reply({ success: false, error: 'Valid location ID is required.' }, 400);

    const { data, error } = await supabaseAdmin
      .from('locations')
      .delete()
      .eq('id', id)
      .eq('owner_id', user.id)
      .select('id');

    if (error) throw error;
    if (!data?.length) return reply({ success: false, error: 'Location not found on your account.' }, 404);
    return reply({ success: true });
  } catch (err) {
    return reply({ success: false, error: err.message || 'Could not delete location.' }, 500);
  }
}
