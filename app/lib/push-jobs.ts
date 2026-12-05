import prisma from "@/app/lib/prisma";
import dayjs from "@/app/lib/dayjs";
import { windowStart, stagesFor } from "@/app/lib/recurrence";
import { sendPushToMany } from "@/app/lib/push";

// Ligne de date/heure des notifs de rappel, en heure du serveur (TZ=
// Europe/Paris dans docker-compose, sinon UTC et décalage de 1-2 h).
// Ordre : retard d'abord, puis aujourd'hui/demain, sinon date absolue.
function dueLabel(dueDate: Date): string {
  const due = dayjs(dueDate);
  const time = due.format("HH:mm");
  if (due.isBefore(dayjs())) return `En retard (${due.format("D MMM [à] HH:mm")})`;
  if (due.isSame(dayjs(), "day")) return `Aujourd'hui à ${time}`;
  if (due.isSame(dayjs().add(1, "day"), "day")) return `Demain à ${time}`;
  return `Le ${due.format("dddd D MMMM [à] HH:mm")}`;
}

// DayOfWeek Prisma → jour ISO (plugin isoWeek : 1 = lundi .. 7 = dimanche).
const ISO_WEEKDAY: Record<string, number> = {
  MONDAY: 1,
  TUESDAY: 2,
  WEDNESDAY: 3,
  THURSDAY: 4,
  FRIDAY: 5,
  SATURDAY: 6,
  SUNDAY: 7,
};

// Prochain début d'un événement strictement après `now`, en heure serveur
// (TZ=Europe/Paris en prod — même convention que dueLabel) :
// - récurrent (dayOfWeek) : prochaine date portant ce jour, à startTime ;
// - ponctuel (specificDate) : le formulaire stocke `${date}T${startTime}:00.000Z`,
//   donc le jour civil est la composante UTC et l'heure un wall-clock local ;
//   null une fois la date passée.
export function nextScheduleStart(
  ev: { dayOfWeek: string | null; specificDate: Date | null; startTime: string },
  now: dayjs.Dayjs
): dayjs.Dayjs | null {
  const [h, m] = ev.startTime.split(":").map(Number);

  if (ev.dayOfWeek) {
    const target = ISO_WEEKDAY[ev.dayOfWeek];
    if (!target) return null;
    const today = now.startOf("day");
    let date = today.isoWeekday(target); // même semaine civile que today
    if (date.isBefore(today)) date = date.add(7, "day");
    const start = date.hour(h).minute(m).second(0).millisecond(0);
    return start.isAfter(now) ? start : start.add(7, "day");
  }

  if (ev.specificDate) {
    const civil = dayjs.utc(ev.specificDate).format("YYYY-MM-DD");
    const start = dayjs(civil).hour(h).minute(m).second(0).millisecond(0);
    return start.isAfter(now) ? start : null;
  }

  return null;
}

export async function runRealtimePushJob(): Promise<{
  reminders: number;
  budgets: number;
  nudges: number;
  schedules: number;
}> {
  const now = dayjs();
  const to = now.add(365, "day").toDate();

  let remindersSent = 0;
  let budgetsSent = 0;
  let nudgesSent = 0;
  let schedulesSent = 0;

  // ---- Rappels (temps réel) ----
  // Pas de borne basse sur dueDate : un cron toutes les 3 min ne doit pas
  // perdre un rappel en retard de plus d'1 min — sentStages < 7 (3 bits, tous
  // les paliers envoyés) suffit à arrêter de le re-sélectionner une fois fait.
  const reminders = await prisma.reminder.findMany({
    where: {
      status: "PENDING",
      notifyTiming: "REALTIME",
      dueDate: { lte: to },
      sentStages: { lt: 7 },
    },
    include: { user: { include: { pushSubscriptions: true } } },
  });

  for (const r of reminders) {
    const like = {
      type: r.type,
      frequency: r.frequency,
      customIntervalDays: r.customIntervalDays,
      startDate: r.startDate,
      dueDate: r.dueDate,
      recurrenceEndDate: r.recurrenceEndDate,
      isRecurring: r.isRecurring,
      createdAt: r.createdAt,
    };
    const start = windowStart(like);
    const durMs = dayjs(r.dueDate).diff(start);
    if (durMs <= 0) continue;
    const stages = stagesFor(durMs);

    let bits = r.sentStages ?? 0;
    let highestUnset = -1;
    const passed: number[] = [];
    for (let i = 0; i < stages.length; i++) {
      const t = start.add((stages[i] / 100) * durMs, "millisecond");
      if (now.isAfter(t) || now.isSame(t)) {
        passed.push(i);
        if (!(bits & (1 << i)) && i > highestUnset) highestUnset = i;
      }
    }
    if (highestUnset >= 0) {
      // Ne marque les paliers "envoyés" que si au moins un envoi a vraiment
      // réussi — sinon (aucun abonnement, ou échec webpush) on laisse les
      // bits intacts pour retenter au prochain cron, au lieu de brûler le
      // palier pour de bon.
      let sent = 0;
      if (r.user.pushSubscriptions.length > 0) {
        sent = await sendPushToMany(r.user.pushSubscriptions, {
          title: r.title,
          body:
            (r.type === "PURCHASE"
              ? "Liste de courses à faire"
              : r.description || "Rappel") +
            `\n${dueLabel(r.dueDate)}`,
        });
      }
      if (sent > 0) {
        remindersSent++;
        for (const i of passed) bits |= 1 << i;
        // Un rappel déjà en retard dont le palier 100 % vient de partir : on
        // pose lastNudgeAt tout de suite, sinon la relance 12 h ci-dessous le
        // selectionnerait dans le même tick et enverrait deux notifs d'affilée.
        const overdueNow = dayjs(r.dueDate).isBefore(now);
        await prisma.reminder.update({
          where: { id: r.id },
          data: { sentStages: bits, ...(overdueNow ? { lastNudgeAt: now.toDate() } : {}) },
        });
      }
    }
  }

  // ---- Relance des rappels en retard (toutes les 12 h, jusqu'au cochage) ----
  // Concerne aussi les MORNING : le résumé du matin ne couvre que la journée en
  // cours, donc un rappel oublié la veille ne serait jamais repris sans ça.
  // `dueDate < now - 12h` fait office de premier déclencheur (12 h après
  // l'échéance, pas dessus — le palier 100 % vient déjà de dire « En retard »),
  // et `lastNudgeAt` cadence les suivantes.
  const nudgeCutoff = now.subtract(12, "hour").toDate();
  const overdue = await prisma.reminder.findMany({
    where: {
      status: "PENDING",
      dueDate: { lt: nudgeCutoff },
      OR: [{ lastNudgeAt: null }, { lastNudgeAt: { lt: nudgeCutoff } }],
    },
    include: { user: { include: { pushSubscriptions: true } } },
  });

  for (const r of overdue) {
    const subs = r.user.pushSubscriptions;
    if (subs.length === 0) continue;
    const sent = await sendPushToMany(subs, {
      title: r.title,
      body: `Toujours pas fait — échéance dépassée le ${dayjs(r.dueDate).format(
        "dddd D MMMM [à] HH:mm"
      )}`,
    });
    if (sent > 0) {
      nudgesSent++;
      await prisma.reminder.update({
        where: { id: r.id },
        data: { lastNudgeAt: now.toDate() },
      });
    }
  }

  // ---- Budgets (seuils 80/95/100 % par période) ----
  const budgets = await prisma.budget.findMany({
    where: { periodStart: { lte: now.toDate() }, periodEnd: { gte: now.toDate() } },
    include: { user: { include: { pushSubscriptions: true } }, category: true },
  });

  for (const b of budgets) {
    const subs = b.user.pushSubscriptions;
    if (subs.length === 0) continue;

    const agg = await prisma.transaction.aggregate({
      where: {
        userId: b.userId,
        date: { gte: b.periodStart, lte: b.periodEnd },
        ...(b.categoryId ? { categoryId: b.categoryId } : { type: "EXPENSE" }),
      },
      _sum: { amount: true },
    });
    const spent = Number(agg._sum.amount ?? 0);
    const amount = Number(b.amount);
    const pct = amount > 0 ? (spent / amount) * 100 : 0;

    const crossed =
      pct >= 100 ? 100 : pct >= 95 ? 95 : pct >= 80 ? 80 : 0;
    if (!crossed) continue;

    const newPeriod = !b.alertSentAt || dayjs(b.alertSentAt).isBefore(b.periodStart);
    const already = newPeriod ? 0 : b.alertLevel ?? 0;
    if (crossed <= already) continue;

    const name = b.category ? b.category.name : "Global";
    await sendPushToMany(subs, {
      title: `Budget ${name}`,
      body: `À ${Math.round(pct)} % (${spent.toLocaleString("fr-FR")} / ${amount.toLocaleString("fr-FR")} ${b.user.currency})`,
    });
    budgetsSent++;
    await prisma.budget.update({
      where: { id: b.id },
      data: { alertLevel: crossed, alertSentAt: now.toDate() },
    });
  }

  // ---- Plannings (« me prévenir 20 min avant », délai fixe) ----
  // Fenêtre [début-20 min, début) sur la prochaine occurrence : avec le tick de
  // 3 min la notif part dans les 3 min suivant l'entrée en fenêtre. notifiedFor
  // fige l'occurrence notifiée — sinon le tick suivant renverrait la même notif ;
  // pour un récurrent l'occurrence change chaque semaine, donc ça repart seul.
  const scheduleEvents = await prisma.scheduleEvent.findMany({
    where: { isActive: true, notifyBeforeStart: true },
    include: { user: { include: { pushSubscriptions: true } } },
  });

  for (const ev of scheduleEvents) {
    const start = nextScheduleStart(ev, now);
    if (!start) continue; // ponctuel déjà commencé
    if (now.isBefore(start.subtract(20, "minute"))) continue; // pas encore l'heure
    if (ev.notifiedFor?.getTime() === start.valueOf()) continue;

    const subs = ev.user.pushSubscriptions;
    if (subs.length === 0) continue;
    const when = start.isSame(now, "day") ? "aujourd'hui" : "demain";
    const sent = await sendPushToMany(subs, {
      title: ev.title,
      body: `Commence dans 20 min — ${when} à ${start.format("HH:mm")}`,
    });
    if (sent > 0) {
      schedulesSent++;
      await prisma.scheduleEvent.update({
        where: { id: ev.id },
        data: { notifiedFor: start.toDate() },
      });
    }
  }

  return {
    reminders: remindersSent,
    budgets: budgetsSent,
    nudges: nudgesSent,
    schedules: schedulesSent,
  };
}

export async function runDigestJob(): Promise<{ digest: number }> {
  const start = dayjs().startOf("day").toDate();
  const end = dayjs().endOf("day").toDate();

  const reminders = await prisma.reminder.findMany({
    where: {
      status: "PENDING",
      notifyTiming: "MORNING",
      dueDate: { gte: start, lte: end },
    },
    include: { user: { include: { pushSubscriptions: true } } },
    orderBy: { dueDate: "asc" },
  });

  type RemItem = { title: string; dueDate: Date };
  const byUser = new Map<
    string,
    { subs: (typeof reminders)[number]["user"]["pushSubscriptions"]; items: RemItem[] }
  >();
  for (const r of reminders) {
    const entry =
      byUser.get(r.userId) ??
      { subs: r.user.pushSubscriptions, items: [] };
    entry.items.push({ title: r.title, dueDate: r.dueDate });
    entry.subs = r.user.pushSubscriptions;
    byUser.set(r.userId, entry);
  }

  let sent = 0;
  for (const { subs, items } of byUser.values()) {
    if (subs.length === 0) continue;
    const body = items
      .map((r) => `• ${r.title} (${dayjs(r.dueDate).format("HH:mm")})`)
      .join("\n");
    sent += await sendPushToMany(subs, {
      title: "Résumé du jour",
      body,
    });
  }

  return { digest: sent };
}
