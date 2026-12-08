import { NextRequest, NextResponse } from "next/server";
import { resolveActor } from "@/lib/actor";
import { logActivity } from "@/lib/activity-log";
import {
  db_addCustomer, db_addCustomerCard, db_addPoints, db_addStamp, db_addSpend, db_adjustBalance,
  db_deleteCustomer, db_getAll, findTenantByCardId,
  db_deductReward, db_addRedemption, db_incrementRewardUsage,
  db_recordPendingReferral, db_creditPendingReferrals, db_wouldReferralSucceed,
  db_computeFrozenCustomerIds, db_getCustomerIdForCard,
} from "@/lib/server-db";
import { walletNotificationService } from "@/lib/wallet-notification-service";
import { auth } from "@/auth";
import { getUserById } from "@/lib/users";
import { PLAN_LIMITS } from "@/lib/plan-limits";
import { isTrialExpired } from "@/lib/plan-billing";
import { createClientAccount, getClientAccount, verifyClientPassword } from "@/lib/client-accounts";
import { sendWelcomeClient } from "@/lib/mailer";
import { checkRateLimit, getIp, tooManyRequests } from "@/lib/rate-limit";
import { createClientSession, resolveClientSession } from "@/lib/client-sessions";
import { findClientCards } from "@/lib/client-lookup";
import { z } from "zod";
import { getTenantSettings } from "@/lib/settings-db";
import { isValidPhone } from "@/lib/validation";

const RegisterSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("new"),
    cardId: z.string().min(1),
    name: z.string().min(1).max(100),
    email: z.string().email().optional().or(z.literal("")),
    phone: z.string().max(30).optional().refine((v) => !v || !v.trim() || isValidPhone(v), {
      message: "Numéro de téléphone invalide.",
    }),
    password: z.string().min(6).max(128).optional(),
    ref: z.string().optional(),
  }),
  z.object({
    mode: z.literal("existing"),
    cardId: z.string().min(1),
    email: z.string().email(),
    password: z.string().min(1).max(128),
    ref: z.string().optional(),
  }),
  // Client déjà connecté (cookie de session) : ajout de la carte en un clic
  z.object({
    mode: z.literal("session"),
    cardId: z.string().min(1),
    ref: z.string().optional(),
  }),
]);

// Première visite réelle d'un filleul → crédite son parrain + synchro wallet
function creditReferralsOnFirstVisit(tenantId: string, customerId: string): void {
  db_creditPendingReferrals(tenantId, customerId)
    .then((referrerCards) => {
      for (const cardId of referrerCards) {
        walletNotificationService.updatePoints(cardId).catch(console.error);
      }
    })
    .catch(console.error);
}

// POST — appelé depuis /join/[cardId] (sans session auth) — cherche le tenant par cardId
export async function POST(req: NextRequest) {
  // 20 tentatives / 15 min par IP (plus souple que le login car inclut l'inscription)
  if (!checkRateLimit(`register:${getIp(req)}`, 20, 15 * 60 * 1000)) {
    return tooManyRequests();
  }
  try {
    const parsed = RegisterSchema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json({ error: "Données invalides." }, { status: 400 });
    }
    const body = parsed.data;
    const { mode, cardId } = body;
    // password existe sur les deux variantes mais avec types différents — on accède via body directement
    const password = "password" in body ? (body.password as string | undefined) : undefined;

    const tenantId = await findTenantByCardId(cardId);
    if (!tenantId) return NextResponse.json({ error: "Card not found" }, { status: 404 });

    // Config de la carte : TOUJOURS lue côté serveur (jamais depuis le client —
    // sinon n'importe qui s'injecte des points/bonus)
    let welcomePoints = 0;
    let cardLoyaltyMode: "stamps" | "points" = "stamps";
    let cardStampsRequired = 8;
    let cardReferral: { enabled: boolean; referrerBonus: number; referredBonus: number } | undefined;
    let tenantCards: Array<{ id: string; active?: boolean }> = [];
    try {
      const blob = await getTenantSettings(tenantId);
      const cfg = blob.loyaltyCards.find((c) => c.id === cardId);
      welcomePoints = cfg?.welcomePoints ?? 0;
      cardLoyaltyMode = cfg?.loyaltyMode ?? "stamps";
      cardStampsRequired = cfg?.stampsRequired ?? 8;
      cardReferral = cfg?.referral;
      tenantCards = blob.loyaltyCards; // triées par date de création
    } catch { /* 0 par défaut */ }

    // Vérifier la limite de clients selon le plan
    const user = await getUserById(tenantId);
    // Essai gratuit expiré : service suspendu jusqu'au choix d'un plan
    if (isTrialExpired(user)) {
      return NextResponse.json(
        { error: "Ce commerce n'accepte plus de nouvelles inscriptions pour le moment." },
        { status: 403 },
      );
    }
    // Cartes gelées au-delà de la limite du plan : le commerçant choisit ses
    // cartes actives (champ active) ; les places restantes vont aux plus
    // anciennes. Aucune donnée supprimée — nouvelles inscriptions bloquées.
    if (user && tenantCards.length > 0) {
      const maxCards = (PLAN_LIMITS[user.plan] ?? PLAN_LIMITS["starter"]).cards;
      if (maxCards !== Infinity) {
        const prioritized = [...tenantCards]
          .sort((a, b) => (a.active === false ? 1 : 0) - (b.active === false ? 1 : 0));
        const allowedIds = new Set(prioritized.slice(0, maxCards).map((c) => c.id));
        if (!allowedIds.has(cardId)) {
          return NextResponse.json(
            { error: "Ce programme de fidélité n'est plus disponible pour le moment." },
            { status: 403 },
          );
        }
      }
    }
    if (user) {
      const limit = (PLAN_LIMITS[user.plan] ?? PLAN_LIMITS["starter"]).clients;
      if (limit !== Infinity) {
        const current = (await db_getAll(tenantId)).customers.length;
        if (current >= limit) {
          return NextResponse.json(
            { error: `Limite de ${limit} clients atteinte pour ce commerce.` },
            { status: 403 },
          );
        }
      }
    }

    let clientName: string;
    let clientEmail: string;
    let clientPhone: string;
    // Par défaut on peut accorder une session — sauf cas détecté ci-dessous
    // (mode "new" avec un email qui a déjà un historique ailleurs et aucun
    // mot de passe pour le prouver : voir plus bas).
    let grantSession = true;

    if (mode === "session") {
      // ── Client déjà connecté : le cookie de session fait foi ─────────────
      const token = req.cookies.get("comeback_client")?.value;
      const email = token ? await resolveClientSession(token) : null;
      if (!email) {
        return NextResponse.json({ error: "Session expirée. Connectez-vous." }, { status: 401 });
      }
      const account = await getClientAccount(email);
      let name = account?.name ?? "";
      if (!name) {
        // Compte sans fiche : reprendre le nom d'une carte existante
        const cards = await findClientCards(email);
        name = cards[0]?.customerName ?? email.split("@")[0];
      }
      clientName = name;
      clientEmail = email;
      clientPhone = "";
    } else if (mode === "existing") {
      // ── Compte existant : vérifier email + mot de passe ──────────────────
      const email = (body.email as string)?.toLowerCase().trim();
      if (!email || !password) {
        return NextResponse.json({ error: "Email et mot de passe requis." }, { status: 400 });
      }
      const account = await getClientAccount(email);
      if (!account) {
        return NextResponse.json({ error: "Aucun compte trouvé avec cet email." }, { status: 401 });
      }
      const ok = await verifyClientPassword(email, password);
      if (!ok) {
        return NextResponse.json({ error: "Mot de passe incorrect." }, { status: 401 });
      }
      clientName = account.name;
      clientEmail = email;
      clientPhone = "";
    } else {
      // ── Nouveau compte ────────────────────────────────────────────────────
      const newBody = body as Extract<typeof body, { mode: "new" }>;
      const name = newBody.name?.trim();
      const email = newBody.email?.toLowerCase().trim() ?? "";
      if (!name) return NextResponse.json({ error: "Le nom est requis." }, { status: 400 });

      // Bloquer si l'email est déjà pris
      if (email) {
        const existingAccount = await getClientAccount(email);
        if (existingAccount) {
          return NextResponse.json(
            { error: "Cet email est déjà associé à un compte ComeBack. Utilisez \"J'ai déjà un compte\"." },
            { status: 409 },
          );
        }
      }

      clientName = name;
      clientEmail = email;
      clientPhone = newBody.phone ?? "";

      // Créer le compte si email + mot de passe fournis
      if (email && password && typeof password === "string") {
        await createClientAccount(email, password, name);
      } else if (email) {
        // Aucun mot de passe fourni : si cet email a déjà des cartes ailleurs
        // (chez un autre commerce), on ne peut pas prouver que c'est bien son
        // propriétaire qui s'inscrit ici — sinon n'importe qui pourrait
        // rejoindre un nouveau commerce avec l'email de quelqu'un d'autre et
        // hériter d'une session qui expose tout son historique existant.
        // L'inscription à CE commerce reste créée normalement, seule la
        // connexion automatique est sautée.
        const priorCards = await findClientCards(email);
        if (priorCards.length > 0) grantSession = false;
      }
    }

    // Empêcher la double inscription à CETTE carte précise — pas au commerce en
    // général : un client déjà connu de ce commerce (fiche `customers`
    // existante, ex. son ancienne carte a été supprimée par le commerçant puis
    // remplacée par une nouvelle) doit pouvoir rejoindre la nouvelle carte au
    // lieu d'être bloqué comme "déjà inscrit" alors qu'il n'a plus aucune carte.
    let existingCustomerId: string | null = null;
    if (clientEmail) {
      const db = await db_getAll(tenantId);
      const existingCustomer = db.customers.find((c) => c.email.toLowerCase() === clientEmail);
      if (existingCustomer) {
        const alreadyHasThisCard = db.customerCards.some(
          (cc) => cc.customerId === existingCustomer.id && cc.cardId === cardId,
        );
        if (alreadyHasThisCard) {
          return NextResponse.json({ error: "Vous êtes déjà inscrit à cette carte.", alreadyExists: true }, { status: 409 });
        }
        existingCustomerId = existingCustomer.id;
      }
    }

    const now = new Date().toISOString();
    const customerId = existingCustomerId ?? `c${Date.now()}${Math.random().toString(36).slice(2, 5)}`;
    const customerCardId = `cc${Date.now()}${Math.random().toString(36).slice(2, 5)}`;

    // Parrainage : le FILLEUL reçoit son bonus dès l'inscription (même
    // confiance que les points de bienvenue — baké dans les valeurs initiales,
    // pas d'update séparée pour ne pas déclencher un enregistrement de visite).
    // Le PARRAIN, lui, n'est crédité qu'à la première visite réelle du filleul
    // (anti-farm) — voir creditReferralsOnFirstVisit.
    const ref = body.ref;
    const referralAllowed = (PLAN_LIMITS[user?.plan ?? "starter"] ?? PLAN_LIMITS.starter).referralEnabled;
    const referralWillApply = !!(ref && referralAllowed && cardReferral?.enabled && clientEmail
      && await db_wouldReferralSucceed(tenantId, ref, clientEmail));

    let initialStamps = 0;
    let initialPoints = welcomePoints;
    if (referralWillApply && cardReferral && cardReferral.referredBonus > 0) {
      if (cardLoyaltyMode === "stamps") initialStamps = Math.min(cardReferral.referredBonus, cardStampsRequired);
      else initialPoints += cardReferral.referredBonus;
    }

    if (existingCustomerId) {
      // Identité déjà connue de ce commerce — on ne recrée pas la fiche
      // customers, juste le lien vers cette nouvelle carte.
      await db_addCustomerCard(tenantId,
        { id: customerCardId, customerId, cardId, stamps: initialStamps, points: initialPoints, referralCount: 0, joinDate: now, lastActivity: now }
      );
    } else {
      await db_addCustomer(tenantId,
        { id: customerId, name: clientName, email: clientEmail, phone: clientPhone, joinDate: now, totalVisits: 0, lastVisitAt: null },
        { id: customerCardId, customerId, cardId, stamps: initialStamps, points: initialPoints, referralCount: 0, joinDate: now, lastActivity: now }
      );
    }

    if (referralWillApply) {
      try {
        await db_recordPendingReferral(tenantId, ref!, customerId, clientEmail);
      } catch { /* ignore referral errors */ }
    }

    // Email de bienvenue (fire-and-forget, uniquement pour nouveaux comptes)
    if (mode === "new" && clientEmail) {
      const tenantUser = await getUserById(tenantId);
      const storeName = tenantUser?.storeName ?? "ce commerce";
      sendWelcomeClient(clientEmail, clientName, storeName).catch(console.error);
    }

    // stamps/points renvoyés pour que le premier pass Wallet téléchargé
    // reflète bien le bonus de bienvenue/parrainage déjà crédité en base
    // (sinon il affiche "0" même quand le filleul a reçu des tampons/points).
    const res = NextResponse.json({ ok: true, customerId, customerCardId, clientName, stamps: initialStamps, points: initialPoints });

    // Auto-connecter le client avec un token de session opaque
    if (clientEmail && grantSession) {
      const token = await createClientSession(clientEmail);
      res.cookies.set("comeback_client", token, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        maxAge: 60 * 60 * 24 * 180,
        path: "/",
      });
    }

    return res;
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

// GET — appelé depuis le dashboard (avec session)
export async function GET(req: NextRequest) {
  const resolved = await resolveActor(req);
  if (!resolved) {
    // Le mode ccId (page /process) doit distinguer « non connecté » de « vide »
    if (req.nextUrl.searchParams.get("ccId")) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    return NextResponse.json({ customers: [], customerCards: [], redemptions: [] });
  }
  const tenantId = resolved.tenantId;
  const data = await db_getAll(tenantId);

  // Lecture directe d'une carte client (page /process après scan du QR wallet)
  const ccId = req.nextUrl.searchParams.get("ccId");
  if (ccId) {
    const cc = data.customerCards.find((c) => c.id === ccId);
    if (!cc) return NextResponse.json({ error: "Carte introuvable." }, { status: 404 });
    const customer = data.customers.find((c) => c.id === cc.customerId) ?? null;
    let loyaltyCard = null;
    try {
      const blob = await getTenantSettings(tenantId);
      loyaltyCard = blob.loyaltyCards.find((c: { id: string }) => c.id === cc.cardId) ?? null;
    } catch { /* settings manquants */ }
    return NextResponse.json({ customerCard: cc, customer, loyaltyCard });
  }

  // Recherche rapide par nom/email (pour le scanner)
  const q = req.nextUrl.searchParams.get("q")?.toLowerCase().trim();
  if (q) {
    const filtered = data.customers.filter(
      (c) => c.name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q) || c.phone.includes(q),
    );
    const ids = new Set(filtered.map((c) => c.id));
    // Lire les loyalty cards depuis Supabase
    let loyaltyCards: { id: string; name: string; loyaltyMode: string }[] = [];
    try {
      const blob = await getTenantSettings(tenantId);
      loyaltyCards = blob.loyaltyCards;
    } catch { /* pas de settings */ }
    return NextResponse.json({
      customers: filtered,
      customerCards: data.customerCards.filter((cc) => ids.has(cc.customerId)),
      redemptions: data.redemptions.filter((r) => ids.has(r.customerId)),
      loyaltyCards,
    });
  }

  return NextResponse.json(data);
}

// PATCH — appelé depuis le dashboard (avec session) pour ajouter tampon/points
export async function PATCH(req: NextRequest) {
  // Commerçant (NextAuth) OU employé ayant déverrouillé ce commerce.
  // Le chemin commerçant est identique à avant : resolveActor le renvoie en
  // premier et ne consulte la session employé que s'il n'y en a pas.
  const resolved = await resolveActor(req);
  if (!resolved) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const { tenantId, actor } = resolved;

  try {
    const body = await req.json();
    const { action, customerCardId, points, euros, count } = body;
    // Essai gratuit expiré : service suspendu
    const patchUser = await getUserById(tenantId);
    if (isTrialExpired(patchUser)) {
      return NextResponse.json({ error: "Essai terminé — choisissez un plan pour continuer." }, { status: 403 });
    }
    // Client gelé (au-delà de la limite du plan après un downgrade) : le
    // commerçant garde ses données mais ne peut plus faire cumuler ce client
    // tant qu'il n'est pas repassé à un plan supérieur. Recalculé à chaque
    // appel (jamais stocké) — même principe que le gel des cartes.
    // Une correction qui AJOUTE est un crédit comme un autre ; un retrait reste
    // permis sur un client gelé (corriger une erreur ne fait rien cumuler).
    const creditManuel = action === "adjust" && Number(body.delta) > 0;
    if ((action === "stamp" || action === "points" || creditManuel) && patchUser) {
      const maxClients = (PLAN_LIMITS[patchUser.plan] ?? PLAN_LIMITS["starter"]).clients;
      if (maxClients !== Infinity) {
        const custId = await db_getCustomerIdForCard(tenantId, customerCardId);
        if (custId) {
          const frozen = await db_computeFrozenCustomerIds(tenantId, maxClients);
          if (frozen.has(custId)) {
            return NextResponse.json(
              { error: "Ce client est au-delà de la limite de votre plan. Passez à un plan supérieur pour réactiver son compte." },
              { status: 403 },
            );
          }
        }
      }
    }
    if (action === "stamp") {
      // `count` absent = 1 : les onglets/téléphones encore sur l'ancienne
      // version du JS continuent de fonctionner à l'identique.
      const result = await db_addStamp(tenantId, customerCardId, count ?? 1);
      // Carte absente côté serveur (données locales périmées) : refuser au lieu
      // de répondre ok — sinon l'UI croit que le tampon est enregistré
      if (!result) return NextResponse.json({ error: "Carte introuvable — resynchronisez vos données." }, { status: 404 });
      const { card, added, requested, stampsRequired, alreadyFull } = result;
      // Aucun tampon crédité (carte déjà pleine) : pas de push wallet ni de
      // crédit de parrainage — rien n'a changé côté client.
      if (added > 0) {
        walletNotificationService.updateStamps(customerCardId).catch(console.error);
        creditReferralsOnFirstVisit(tenantId, card.customerId);
      }
      if (added > 0) {
        logActivity(tenantId, {
          type: "visit", customerId: card.customerId, customerCardId,
          amount: added, label: `+${added} tampon${added > 1 ? "s" : ""}`,
        }, actor);
      }
      return NextResponse.json({
        ok: true, stamps: card.stamps, points: card.points,
        added, requested, stampsRequired, alreadyFull,
      });
    } else if (action === "points") {
      // Un nombre de points venu du navigateur : entier positif et raisonnable
      // uniquement. Un négatif retirait des points, une valeur non numérique
      // corrompait le solde.
      const pts = Number(points);
      if (!Number.isInteger(pts) || pts <= 0 || pts > 100000) {
        return NextResponse.json({ error: "Nombre de points invalide." }, { status: 400 });
      }
      const card = await db_addPoints(tenantId, customerCardId, pts);
      if (!card) return NextResponse.json({ error: "Carte introuvable — resynchronisez vos données." }, { status: 404 });
      walletNotificationService.updatePoints(customerCardId).catch(console.error);
      creditReferralsOnFirstVisit(tenantId, card.customerId);
      // Cumule les euros réellement dépensés — sert au calcul du rang
      // (Silver/Gold/Platine) sur les cartes en mode points.
      if (typeof euros === "number" && euros > 0) {
        db_addSpend(tenantId, card.customerId, euros).catch(console.error);
      }
      logActivity(tenantId, {
        type: "points_added", customerId: card.customerId, customerCardId,
        amount: pts, label: `+${pts} points`,
      }, actor);
      return NextResponse.json({ ok: true, stamps: card.stamps, points: card.points });
    } else if (action === "adjust") {
      // Correction manuelle depuis la fiche client : montant libre, en plus
      // ou en moins. Ni visite, ni crédit de parrainage, ni dépense cumulée :
      // ce n'est pas un passage en caisse.
      const result = await db_adjustBalance(tenantId, customerCardId, Number(body.delta));
      if (!result.ok) {
        return NextResponse.json(
          { error: result.notFound ? "Carte introuvable — resynchronisez vos données." : result.reason },
          { status: result.notFound ? 404 : 422 },
        );
      }
      const { card, unit, applied, customerId } = result;
      if (unit === "stamps") walletNotificationService.updateStamps(customerCardId).catch(console.error);
      else walletNotificationService.updatePoints(customerCardId).catch(console.error);
      const n = Math.abs(applied);
      const nom = unit === "stamps" ? `tampon${n > 1 ? "s" : ""}` : `point${n > 1 ? "s" : ""}`;
      logActivity(tenantId, {
        type: "adjustment", customerId, customerCardId,
        amount: applied, label: `Correction : ${applied > 0 ? "+" : "−"}${n} ${nom}`,
      }, actor);
      return NextResponse.json({ ok: true, stamps: card.stamps, points: card.points, applied, unit });
    } else if (action === "reward") {
      const { rewardName, rewardEmoji, cost, costType, customerId } = body;
      if ((costType !== "stamps" && costType !== "points") || !Number.isInteger(cost) || cost <= 0) {
        return NextResponse.json({ error: "Récompense invalide." }, { status: 400 });
      }
      // db_deductReward refuse déjà un solde insuffisant, mais son résultat
      // était ignoré : la récompense était inscrite à l'historique et le
      // compteur d'utilisation incrémenté même quand rien n'avait été déduit,
      // et l'écran annonçait un succès. On honore le résultat.
      const deduct = await db_deductReward(tenantId, customerCardId, costType, cost);
      if (!deduct.success) {
        return NextResponse.json(
          { error: deduct.reason ?? "Récompense impossible à valider." },
          { status: 422 },
        );
      }
      // Historique + compteur seulement après une déduction réellement faite
      await db_addRedemption(tenantId, {
        customerId,
        customerCardId,
        rewardName,
        rewardEmoji,
        cost,
        costType,
        redeemedAt: new Date().toISOString(),
      });
      await db_incrementRewardUsage(tenantId, rewardName);
      logActivity(tenantId, {
        type: "reward", customerId, customerCardId,
        amount: cost, label: `${rewardName} utilisé`,
      }, actor);
      if (costType === "stamps") walletNotificationService.updateStamps(customerCardId).catch(console.error);
      else walletNotificationService.updatePoints(customerCardId).catch(console.error);
      // Soldes à jour pour que l'écran s'aligne sur la vérité serveur
      return NextResponse.json({
        ok: true,
        stamps: deduct.card?.stamps,
        points: deduct.card?.points,
      });
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

// DELETE — appelé depuis le dashboard (avec session)
export async function DELETE(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  try {
    const { customerId } = await req.json();
    if (!customerId) return NextResponse.json({ error: "Missing customerId" }, { status: 400 });
    await db_deleteCustomer(session.user.id, customerId);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
