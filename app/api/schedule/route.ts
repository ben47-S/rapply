import { NextRequest, NextResponse } from "next/server";
import dayjs from "dayjs";
import prisma from "@/app/lib/prisma";
import { getUserId } from "@/app/lib/auth";
import { z } from "zod";

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

// Les deux heures sont validées en HH:mm, donc l'ordre lexicographique est
// l'ordre chronologique.
export function endAfterStart(startTime: string, endTime?: string | null) {
  if (!endTime) return true;
  return endTime > startTime;
}

const scheduleEventShape = {
  title: z.string().min(1),
  description: z.string().optional(),
  dayOfWeek: z
    .enum(["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"])
    .optional(),
  specificDate: z.string().datetime().optional(),
  startTime: z.string().regex(HHMM), // "HH:mm"
  endTime: z.string().regex(HHMM).optional(),
  color: z.string().optional(),
  notifyBeforeStart: z.boolean().optional(),
};

const scheduleEventSchema = z
  .object(scheduleEventShape)
  .refine((data) => !!data.dayOfWeek !== !!data.specificDate, {
    message: "Fournir soit dayOfWeek (récurrent), soit specificDate (ponctuel), pas les deux",
  })
  .refine((data) => endAfterStart(data.startTime, data.endTime), {
    message: "L'heure de fin doit être postérieure à l'heure de début",
    path: ["endTime"],
  });

export const scheduleEventPatchSchema = z.object(scheduleEventShape).partial();

// GET /api/schedule
export async function GET(req: NextRequest) {
  const userId = getUserId(req);

  const { searchParams } = new URL(req.url);
  const dayOfWeek = searchParams.get("dayOfWeek");
  const weekStart = searchParams.get("weekStart");
  const daysParam = searchParams.get("days");
  const days = Math.min(Math.max(Number(daysParam) || 7, 1), 7);

  const where: any = { userId, isActive: true };

  if (weekStart && dayjs(weekStart, "YYYY-MM-DD", true).isValid()) {
    const start = dayjs(weekStart).startOf("day").toDate();
    const end = dayjs(weekStart).add(days - 1, "day").endOf("day").toDate();

    where.OR = [
      { dayOfWeek: { not: null } },
      { specificDate: { gte: start, lte: end } },
    ];
  } else if (dayOfWeek) {
    where.dayOfWeek = dayOfWeek as any;
  }

  const events = await prisma.scheduleEvent.findMany({
    where,
    orderBy: [{ dayOfWeek: "asc" }, { startTime: "asc" }],
  });

  return NextResponse.json(events);
}

// POST /api/schedule
export async function POST(req: NextRequest) {
  const userId = getUserId(req);
  const body = await req.json();

  const parsed = scheduleEventSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const event = await prisma.scheduleEvent.create({
    data: {
      ...parsed.data,
      specificDate: parsed.data.specificDate ? new Date(parsed.data.specificDate) : undefined,
      userId,
    },
  });

  return NextResponse.json(event, { status: 201 });
}