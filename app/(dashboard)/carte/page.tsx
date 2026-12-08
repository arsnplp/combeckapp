"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import { Plus, Pencil, Trash2, CreditCard, Check, Lock, Download, Printer, QrCode, Upload, Copy } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import WalletPreview from "@/components/carte/WalletPreview";
import { useStore } from "@/lib/store-context";
import { useNetworkOrigin } from "@/lib/use-network-origin";
import { fetchPlanFeatures } from "@/lib/plan-features";
import type { LoyaltyCard, LoyaltyMode, RankThresholds, StripPresetId } from "@/types";
import QRCode from "qrcode";

interface CardForm {
  name: string;
  welcomeMessage: string;
  backgroundColor: string;
  accentColor: string;
  loyaltyMode: LoyaltyMode;
  stampsRequired: number;
  pointsPerEuro: number;
  welcomePoints: number;
  rankThresholds: RankThresholds;
  // referrerBonus/referredBonus s'interprètent en tampons ou points selon loyaltyMode
  referral: { enabled: boolean; referrerBonus: number; referredBonus: number };
  stripPreset?: string;
}

const defaultForm = (): CardForm => ({
  name: "",
  welcomeMessage: "Merci de votre fidélité !",
  backgroundColor: "#5E2327",
  accentColor: "#E3B988",
  loyaltyMode: "stamps",
  stampsRequired: 8,
  pointsPerEuro: 10,
  welcomePoints: 0,
  rankThresholds: { silver: 2, gold: 5, platine: 10 },
  referral: { enabled: false, referrerBonus: 1, referredBonus: 1 },
  stripPreset: undefined,
});

const stripImages: { id: StripPresetId; name: string; file: string }[] = [
  { id: "salon",    name: "Salon / Beauté",     file: "/card-strips/salon.jpg" },
  { id: "cafe",     name: "Café / Boulangerie", file: "/card-strips/cafe.jpg" },
  { id: "bureau",   name: "Bureau / Équipe",    file: "/card-strips/bureau.jpg" },
  { id: "boutique", name: "Boutique / Mode",    file: "/card-strips/boutique.jpg" },
];

const colorPresets = [
  { name: "Bordeaux",        bg: "#5E2327", accent: "#E3B988" },
  { name: "Rouge grenat",    bg: "#6E2A35", accent: "#E8A9A0" },
  { name: "Chocolat",        bg: "#4B3129", accent: "#D3A66B" },
  { name: "Café expresso",   bg: "#3F312C", accent: "#E3B25E" },
  { name: "Vert forêt",      bg: "#28463C", accent: "#B7D28E" },
  { name: "Vert sauge",      bg: "#3B5A4A", accent: "#CBD9A0" },
  { name: "Bleu pétrole",    bg: "#27495A", accent: "#8FC7D9" },
  { name: "Bleu nuit",       bg: "#233A5A", accent: "#9FB4E8" },
  { name: "Prune",           bg: "#4D315A", accent: "#D8A8E0" },
  { name: "Anthracite",      bg: "#32363D", accent: "#C7CDD6" },
  { name: "Noir graphite",   bg: "#26282C", accent: "#E3C878" },
  { name: "Bronze",          bg: "#6B4A33", accent: "#E8CBA0" },
];

function formToCard(form: CardForm): Omit<LoyaltyCard, "id" | "createdAt"> {
  return { ...form, textColor: "#ffffff", active: true };
}

function buildPassUrl(origin: string, card: LoyaltyCard): string {
  const url = new URL(`${origin}/api/wallet/pass`);
  url.searchParams.set("clientId", "preview");
  url.searchParams.set("name", "Aperçu");
  url.searchParams.set("type", card.loyaltyMode);
  url.searchParams.set("stamps", "3");
  url.searchParams.set("required", String(card.stampsRequired));
  url.searchParams.set("points", "120");
  url.searchParams.set("store", card.name || "ComeBack");
  url.searchParams.set("accent", card.accentColor);
  url.searchParams.set("bg", card.backgroundColor);
  return url.toString();
}

void buildPassUrl;

export default function CartePage() {
  const { loyaltyCards, addLoyaltyCard, updateLoyaltyCard, deleteLoyaltyCard, customerCards, settings, updateSettings } = useStore();
  const networkOrigin = useNetworkOrigin();

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [editingId, setEditingId]   = useState<string | null>(null);
  const [form, setForm]             = useState<CardForm>(defaultForm());
  const [qrDataUrl, setQrDataUrl]   = useState<string>("");
  const [linkCopied, setLinkCopied] = useState(false);
  const [previewQrDataUrl, setPreviewQrDataUrl] = useState<string>("");
  const [saved, setSaved]           = useState(false);
  const [limitError, setLimitError] = useState("");
  const [maxCards, setMaxCards]     = useState(Infinity);
  const [logoPreview, setLogoPreview] = useState<string>("");
  const [logoUploading, setLogoUploading] = useState(false);
  const logoFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (settings.logoUrl) setLogoPreview(`/api/settings/logo?t=${Date.now()}`);
  }, [settings.logoUrl]);

  const handleLogoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setLogoUploading(true);

    const objectUrl = URL.createObjectURL(file);
    const img = new window.Image();
    img.onload = async () => {
      URL.revokeObjectURL(objectUrl);
      // Resize to 256×256 on canvas — keeps upload tiny regardless of original size
      const canvas = document.createElement("canvas");
      canvas.width = 256;
      canvas.height = 256;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img, 0, 0, 256, 256);
      const data = canvas.toDataURL("image/png");

      setLogoPreview(data);
      try {
        const res = await fetch("/api/settings/logo", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ data }),
        });
        const json = await res.json();
        if (json.url) {
          updateSettings({ logoUrl: json.url });
        } else {
          alert("Erreur upload logo : " + (json.error ?? "inconnu"));
        }
      } catch (err) {
        alert("Erreur réseau lors de l'upload : " + String(err));
      } finally {
        setLogoUploading(false);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      setLogoUploading(false);
      alert("Impossible de lire l'image.");
    };
    img.src = objectUrl;
  };
  // ── Image de bannière personnelle ────────────────────────────────────────
  // Même mécanique que le logo juste au-dessus : on lit le fichier, on en
  // fait une dataURL, le serveur recadre et stocke. On ne redimensionne pas
  // ici — une bannière mérite mieux qu'un canvas de navigateur, et sharp le
  // fait proprement côté serveur.
  const [stripUploading, setStripUploading] = useState(false);
  const stripFileRef = useRef<HTMLInputElement>(null);
  const imagePerso = form.stripPreset?.startsWith("custom:") ?? false;

  const handleStripChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Remis à zéro tout de suite : sans ça, renvoyer deux fois le même
    // fichier ne déclenche pas d'événement et rien ne se passe.
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) { alert("Choisissez un fichier image."); return; }
    if (file.size > 6 * 1024 * 1024) { alert("Image trop lourde (max 6 Mo)."); return; }

    setStripUploading(true);
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const res = await fetch("/api/settings/card-strip", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ data: String(reader.result) }),
        });
        const json = await res.json();
        if (res.ok && json.stripPreset) {
          // La version renvoyée change à chaque envoi : c'est elle qui fait
          // repartir la carte vers les téléphones déjà équipés.
          patch({ stripPreset: json.stripPreset });
        } else {
          alert("Envoi impossible : " + (json.error ?? "erreur inconnue"));
        }
      } catch (err) {
        alert("Erreur réseau : " + String(err));
      } finally {
        setStripUploading(false);
      }
    };
    reader.onerror = () => { setStripUploading(false); alert("Impossible de lire l'image."); };
    reader.readAsDataURL(file);
  };

  const [deleteTarget, setDeleteTarget] = useState<LoyaltyCard | null>(null);

  const selected = loyaltyCards.find((c) => c.id === selectedId) ?? loyaltyCards[0] ?? null;
  const patch = (p: Partial<CardForm>) => setForm((prev) => ({ ...prev, ...p }));

  useEffect(() => {
    if (!selectedId && loyaltyCards.length > 0) setSelectedId(loyaltyCards[0].id);
  }, [loyaltyCards, selectedId]);

  useEffect(() => {
    fetchPlanFeatures().then((f) => setMaxCards(f?.maxCards ?? 1));
  }, []);

  const joinUrl = useMemo(() => {
    if (!selected || !networkOrigin) return "";
    // URL courte volontairement : embarquer tout le design en base64 donnait
    // une URL de ~500 caractères, soit un QR de 85x85 modules. À la résolution
    // d'une caméra de téléphone, les modules devenaient trop fins pour être
    // décodés de façon fiable — le scan "ne faisait rien". Ici le QR retombe
    // à ~29x29 modules, comme celui des cartes client qui se scanne sans peine.
    // La page /join va chercher le design via /api/join/[cardId] ; bonus, il
    // est toujours à jour même sur une affiche imprimée il y a des mois.
    // Les anciens QR contenant "?d=" restent lus normalement par /join.
    return `${networkOrigin}/join/${selected.id}`;
  }, [selected, networkOrigin]);

  useEffect(() => {
    if (!joinUrl) { setQrDataUrl(""); return; }
    QRCode.toDataURL(joinUrl, { width: 120, margin: 1, color: { dark: "#0f172a", light: "#ffffff" } })
      .then(setQrDataUrl).catch(() => setQrDataUrl(""));
  }, [joinUrl]);

  // QR factice pour l'aperçu carte (ne pointe vers rien) — évite de dupliquer
  // le vrai QR d'inscription dans le mockup, où il pourrait être confondu
  // avec celui à imprimer juste à côté.
  useEffect(() => {
    QRCode.toDataURL("APERCU-COMEBACK", { width: 120, margin: 1, color: { dark: "#0f172a", light: "#ffffff" } })
      .then(setPreviewQrDataUrl).catch(() => setPreviewQrDataUrl(""));
  }, []);

  // Copie du lien d'inscription, pour l'envoyer par SMS. Le presse-papiers
  // moderne est refusé hors HTTPS et sur certains vieux navigateurs : on
  // retombe alors sur la sélection d'un champ caché.
  const copyJoinUrl = async () => {
    if (!joinUrl) return;
    try {
      await navigator.clipboard.writeText(joinUrl);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = joinUrl;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      if (!ok) return;
    }
    setLinkCopied(true);
    setTimeout(() => setLinkCopied(false), 2000);
  };

  // Nom de fichier propre : "qr-ma-carte.png"
  const slugify = (t: string) =>
    t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") || "carte";

  // PNG haute résolution (2048 px) pour impression / réseaux sociaux
  const downloadQr = async () => {
    if (!joinUrl || !selected) return;
    const png = await QRCode.toDataURL(joinUrl, {
      width: 2048, margin: 2, color: { dark: "#0f172a", light: "#ffffff" },
    });
    const a = document.createElement("a");
    a.href = png;
    a.download = `qr-${slugify(selected.name)}.png`;
    a.click();
  };

  // Affiche A4 prête à imprimer (QR vectoriel = netteté parfaite)
  const printQr = async () => {
    if (!joinUrl || !selected) return;
    const svg = await QRCode.toString(joinUrl, {
      type: "svg", margin: 2, color: { dark: "#0f172a", light: "#ffffff" },
    });
    const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const store = esc(settings.name || "Mon commerce");
    const accent = selected.accentColor || "#16a34a";
    const w = window.open("", "_blank");
    if (!w) { alert("Autorisez les pop-ups pour imprimer l'affiche."); return; }
    w.document.write(`<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<title>QR fidélité — ${store}</title>
<style>
  @page { size: A4 portrait; margin: 0; }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: -apple-system, "Segoe UI", Roboto, sans-serif; color: #0f172a;
         width: 210mm; min-height: 297mm; display: flex; flex-direction: column;
         align-items: center; justify-content: center; padding: 18mm; text-align: center; }
  .band { position: absolute; top: 0; left: 0; right: 0; height: 9mm; background: ${accent}; }
  h1 { font-size: 30pt; font-weight: 800; letter-spacing: -0.5pt; }
  .sub { font-size: 14pt; color: #475569; margin-top: 3mm; }
  .qr { width: 105mm; height: 105mm; margin: 12mm auto; }
  .qr svg { width: 100%; height: 100%; }
  .cta { font-size: 17pt; font-weight: 700; }
  .steps { margin-top: 7mm; font-size: 12pt; color: #334155; line-height: 2; }
  .steps b { color: ${accent}; }
  .foot { position: absolute; bottom: 10mm; left: 0; right: 0; font-size: 9pt; color: #94a3b8; }
</style></head><body>
  <div class="band"></div>
  <h1>${store}</h1>
  <p class="sub">Programme de fidélité — ${esc(selected.name)}</p>
  <div class="qr">${svg}</div>
  <p class="cta">📱 Scannez avec votre téléphone</p>
  <p class="steps">
    <b>1.</b> Scannez le QR code avec l'appareil photo<br>
    <b>2.</b> Inscrivez-vous en 30 secondes<br>
    <b>3.</b> Votre carte arrive dans Apple Wallet ou Google Wallet
  </p>
  <p class="foot">Carte de fidélité digitale — getcomeback.fr</p>
</body></html>`);
    w.document.close();
    setTimeout(() => { w.focus(); w.print(); }, 400);
  };

  const hasStamps = loyaltyCards.some((c) => c.loyaltyMode === "stamps" && c.id !== editingId);
  const hasPoints = loyaltyCards.some((c) => c.loyaltyMode === "points" && c.id !== editingId);

  const openCreate = () => {
    setLimitError("");
    if (loyaltyCards.length >= maxCards) {
      // Plus de renvoi vers « un plan supérieur » : aucun plan ne permet
      // désormais plus d'une carte, promettre le contraire serait mentir.
      setLimitError(
        maxCards === 1
          ? "Une seule carte de fidélité par commerce. Modifiez celle-ci plutôt que d'en créer une autre."
          : `Limite atteinte : maximum ${maxCards} cartes.`,
      );
      return;
    }
    const f = defaultForm();
    if (hasStamps) f.loyaltyMode = "points";
    if (hasPoints) f.loyaltyMode = "stamps";
    setForm(f);
    setEditingId(null);
    setShowCreate(true);
  };

  // Arrivée depuis le tour de bienvenue (?create=1) : ouvre directement la création
  const router = useRouter();
  const searchParams = useSearchParams();
  useEffect(() => {
    if (searchParams.get("create") === "1") {
      openCreate();
      router.replace("/carte");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openEdit = (card: LoyaltyCard) => {
    setLimitError("");
    setForm({
      name: card.name, welcomeMessage: card.welcomeMessage,
      backgroundColor: card.backgroundColor, accentColor: card.accentColor,
      loyaltyMode: card.loyaltyMode, stampsRequired: card.stampsRequired,
      pointsPerEuro: card.pointsPerEuro, welcomePoints: card.welcomePoints,
      rankThresholds: card.rankThresholds ?? { silver: 2, gold: 5, platine: 10 },
      referral: card.referral ?? { enabled: false, referrerBonus: 1, referredBonus: 1 },
      stripPreset: card.stripPreset,
    });
    setEditingId(card.id);
    setShowCreate(true);
  };

  const handleSave = () => {
    if (!form.name.trim() || !settings.logoUrl) return;
    if (editingId) {
      // Les clients qui ont déjà la carte voient la modification dans leur
      // Wallet. Deux changements ont un effet sur leur solde : on prévient
      // avant d'enregistrer plutôt que de le découvrir par un client fâché.
      const avant = loyaltyCards.find((c) => c.id === editingId);
      const porteurs = customerCards.filter((cc) => cc.cardId === editingId);
      if (avant && porteurs.length > 0) {
        if (avant.loyaltyMode !== form.loyaltyMode) {
          const ancien = avant.loyaltyMode === "stamps" ? "tampons" : "points";
          const nouveau = form.loyaltyMode === "stamps" ? "tampons" : "points";
          if (!confirm(
            `${porteurs.length} client${porteurs.length > 1 ? "s ont" : " a"} déjà cette carte. En passant aux ${nouveau}, ` +
            `leurs ${ancien} ne s'affichent plus et ils repartent à 0 ${nouveau} (leurs ${ancien} sont conservés et ` +
            `reviennent si vous repassez aux ${ancien}). Continuer ?`,
          )) return;
        } else if (form.loyaltyMode === "stamps" && form.stampsRequired < avant.stampsRequired) {
          const auDessus = porteurs.filter((cc) => cc.stamps > form.stampsRequired).length;
          if (auDessus > 0 && !confirm(
            `${auDessus} client${auDessus > 1 ? "s ont" : " a"} déjà plus de ${form.stampsRequired} tampons. ` +
            `Ils les gardent et peuvent les utiliser, mais n'en gagneront pas de nouveaux avant d'avoir utilisé une récompense. Continuer ?`,
          )) return;
        }
      }
      updateLoyaltyCard(editingId, formToCard(form));
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } else {
      const card = addLoyaltyCard(formToCard(form));
      setSelectedId(card.id);
    }
    setShowCreate(false);
    setEditingId(null);
  };

  // Suppression confirmée via la modale de prévention uniquement
  const confirmDelete = () => {
    if (!deleteTarget) return;
    const id = deleteTarget.id;
    deleteLoyaltyCard(id);
    if (selectedId === id) setSelectedId(loyaltyCards.find((c) => c.id !== id)?.id ?? null);
    setDeleteTarget(null);
  };

  const deleteTargetClients = deleteTarget
    ? customerCards.filter((cc) => cc.cardId === deleteTarget.id).length
    : 0;

  // Cartes gelées : au-delà de la limite du plan. Le commerçant CHOISIT ses
  // cartes actives ; les places restantes vont aux plus anciennes (même règle
  // que le serveur). Données conservées, nouvelles inscriptions bloquées.
  const allowedIds = (() => {
    if (maxCards === Infinity || loyaltyCards.length <= maxCards) return new Set(loyaltyCards.map((c) => c.id));
    const prioritized = [...loyaltyCards]
      .sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""))
      .sort((a, b) => (a.active === false ? 1 : 0) - (b.active === false ? 1 : 0));
    return new Set(prioritized.slice(0, maxCards).map((c) => c.id));
  })();
  const frozenIds = new Set(loyaltyCards.filter((c) => !allowedIds.has(c.id)).map((c) => c.id));

  // Le commerçant choisit d'activer une carte gelée : elle prend la place de
  // la dernière carte active (rien n'est supprimé, l'autre est gelée)
  const useThisCard = (target: LoyaltyCard) => {
    const allowedSorted = loyaltyCards
      .filter((c) => allowedIds.has(c.id))
      .sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
    const displaced = allowedSorted.slice(Math.max(0, maxCards - 1));
    const displacedNames = displaced.map((c) => c.name).join(", ");
    if (!confirm(`« ${target.name} » deviendra active et remplacera « ${displacedNames} » (qui sera gelée : clients et soldes conservés, plus de nouvelles inscriptions). Continuer ?`)) return;
    updateLoyaltyCard(target.id, { active: true });
    for (const c of displaced) updateLoyaltyCard(c.id, { active: false });
  };

  const modeBlocked = (mode: LoyaltyMode) => {
    if (editingId) return false;
    return mode === "stamps" ? hasStamps : hasPoints;
  };

  return (
    <div className="flex flex-col gap-6 lg:h-full lg:flex-row">
      {/* Left: card list */}
      <div className="flex w-full flex-col gap-3 lg:w-72 lg:flex-shrink-0">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-[12px] font-semibold text-green-600">Cartes</p>
            <h2 className="text-[17px] font-semibold text-slate-900">Mes cartes fidélité</h2>
            <p className="text-[11px] text-slate-400 mt-0.5">Une carte par commerce</p>
          </div>
          <Button size="sm" className="gap-1.5" onClick={openCreate}>
            <Plus className="h-3.5 w-3.5" /> Créer
          </Button>
        </div>

        {limitError && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-700">{limitError}</div>
        )}

        {loyaltyCards.length === 0 ? (
          <div className="flex flex-col items-center gap-4 rounded-2xl border border-dashed border-slate-200 bg-white py-12 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100">
              <CreditCard className="h-6 w-6 text-slate-300" />
            </div>
            <div>
              <p className="text-[14px] font-medium text-slate-700">Aucune carte</p>
              <p className="mt-0.5 text-[12px] text-slate-400">Créez votre première carte de fidélité</p>
            </div>
            <Button size="sm" onClick={openCreate} className="gap-1.5">
              <Plus className="h-3.5 w-3.5" /> Créer une carte
            </Button>
          </div>
        ) : (
          <div className="space-y-2">
            {frozenIds.size > 0 && (
              <div className="rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2.5">
                <p className="text-[12px] font-semibold text-sky-800">
                  🧊 {frozenIds.size} carte{frozenIds.size > 1 ? "s" : ""} gelée{frozenIds.size > 1 ? "s" : ""}
                </p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-sky-700/70">
                  Votre plan permet {maxCards} carte{maxCards > 1 ? "s" : ""} active{maxCards > 1 ? "s" : ""} — c&apos;est vous qui
                  choisissez laquelle avec « Utiliser cette carte ». Les clients et soldes des cartes gelées
                  sont conservés, mais les nouvelles inscriptions y sont bloquées.{" "}
                  <Link href="/abonnement" className="font-semibold underline">Passer au plan supérieur</Link> les réactive toutes instantanément.
                </p>
              </div>
            )}
            {loyaltyCards.map((card) => (
              <div key={card.id} onClick={() => setSelectedId(card.id)} role="button" tabIndex={0}
                onKeyDown={(e) => e.key === "Enter" && setSelectedId(card.id)}
                className={`w-full rounded-2xl border p-4 text-left transition-all cursor-pointer ${
                  selectedId === card.id ? "border-green-200 bg-green-50 ring-1 ring-green-200" : "border-black/[0.06] bg-white hover:border-slate-200 hover:bg-slate-50"
                }`}>
                <div className="flex items-center gap-3">
                  <div className="h-10 w-10 flex-shrink-0 rounded-xl" style={{ background: card.backgroundColor, border: `2px solid ${card.accentColor}50` }}>
                    <div className="flex h-full items-center justify-center text-sm font-bold" style={{ color: card.accentColor }}>
                      {card.name.charAt(0).toUpperCase()}
                    </div>
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[14px] font-semibold text-slate-900">{card.name}</p>
                    <p className="text-[11.5px] text-slate-400">
                      {card.loyaltyMode === "stamps" ? `🎫 ${card.stampsRequired} tampons` : `⭐ ${card.pointsPerEuro} pts/€`}
                    </p>
                    {frozenIds.has(card.id) && (
                      <span className="mt-1 flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 border border-sky-200 px-2 py-0.5 text-[10px] font-semibold text-sky-600">
                          🧊 Gelée
                        </span>
                        <button
                          onClick={(e) => { e.stopPropagation(); useThisCard(card); }}
                          className="rounded-full border border-green-200 bg-green-50 px-2 py-0.5 text-[10px] font-semibold text-green-700 hover:bg-green-100 transition-colors"
                        >
                          Utiliser cette carte
                        </button>
                      </span>
                    )}
                  </div>
                  <div className="flex gap-1">
                    <button onClick={(e) => { e.stopPropagation(); openEdit(card); }}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition-colors">
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button onClick={(e) => { e.stopPropagation(); setDeleteTarget(card); }}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-500 transition-colors">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
            {loyaltyCards.length < maxCards && (
              <button
                type="button"
                onClick={openCreate}
                className="flex w-full items-center gap-3 rounded-2xl border border-dashed border-slate-200 bg-white/60 p-4 text-left transition-colors hover:border-green-300 hover:bg-green-50/50"
              >
                <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50">
                  <Plus className="h-4 w-4 text-slate-400" />
                </div>
                <div>
                  <p className="text-[13.5px] font-semibold text-slate-500">Créer une nouvelle carte</p>
                  <p className="text-[11px] text-slate-400">Ajoutez une nouvelle carte de fidélité à vos clients</p>
                </div>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Right: preview */}
      <div className="flex flex-1 flex-col items-center gap-6 pt-2 lg:items-start lg:justify-center lg:pt-10">
        {selected ? (
          <div className="flex w-full flex-col items-center gap-6 lg:flex-row lg:items-start lg:justify-center lg:gap-8">
            <div className="flex flex-col items-center gap-6">
              <p className="text-[12px] text-slate-400">Aperçu de la carte</p>
              <WalletPreview
                card={selected} currentStamps={3} points={120} clientName="Marie Dupont"
                qrDataUrl={previewQrDataUrl}
                onQrClick={joinUrl ? () => window.open(joinUrl, "_blank") : undefined}
              />
            </div>
            {qrDataUrl && (
              <div className="flex w-full flex-col items-center gap-4 sm:w-56 lg:mt-8">
                <div className="flex w-full flex-col items-center gap-3 rounded-2xl border border-slate-100 bg-white p-5 shadow-sm">
                  <div className="flex h-9 w-9 items-center justify-center rounded-full bg-green-50">
                    <QrCode className="h-4 w-4 text-green-600" />
                  </div>
                  <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">QR d'inscription</p>
                  <div className="flex w-full flex-col gap-1.5">
                    <p className="text-center text-[10.5px] leading-relaxed text-slate-400">
                      Lien à envoyer par SMS à vos clients
                    </p>
                    <button type="button" onClick={copyJoinUrl} title={joinUrl}
                      className="flex w-full items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-left transition-colors hover:bg-slate-100 active:scale-[0.98]">
                      <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium text-slate-700">
                        {joinUrl.replace(/^https?:\/\//, "")}
                      </span>
                      <span className={`flex shrink-0 items-center gap-1 text-[11px] font-semibold ${linkCopied ? "text-green-600" : "text-slate-500"}`}>
                        {linkCopied ? <><Check className="h-3.5 w-3.5" /> Copié</> : <><Copy className="h-3.5 w-3.5" /> Copier</>}
                      </span>
                    </button>
                  </div>
                  <div className="rounded-xl bg-white p-2 ring-1 ring-black/[0.06]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={qrDataUrl} alt="QR inscription" width={130} height={130} className="rounded-md" />
                  </div>
                  <p className="text-center text-[10.5px] text-slate-400 leading-relaxed">
                    Imprimez et posez sur le comptoir.<br />Le client scanne → s'inscrit → reçoit sa carte.
                  </p>
                  <div className="flex w-full gap-2">
                    <button onClick={downloadQr}
                      className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white py-2.5 text-[12px] font-semibold text-slate-700 transition-colors hover:bg-slate-50 active:scale-[0.98]">
                      <Download className="h-3.5 w-3.5" /> PNG HD
                    </button>
                    <button onClick={printQr}
                      className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-green-600 py-2.5 text-[12px] font-semibold text-white shadow-sm shadow-green-600/20 transition-colors hover:bg-green-700 active:scale-[0.98]">
                      <Printer className="h-3.5 w-3.5" /> Affiche A4
                    </button>
                  </div>
                </div>

                <div className="flex w-full flex-col gap-2">
                  <div className="rounded-2xl border border-slate-100 bg-white p-3.5 shadow-sm">
                    <p className="text-[12px] font-semibold text-slate-700">📤 Partage simplifié</p>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-slate-400">
                      Vos clients peuvent ajouter leur carte en 2 clics sur Apple Wallet
                    </p>
                  </div>
                  <Link href="/notifications"
                    className="block rounded-2xl border border-slate-100 bg-white p-3.5 shadow-sm transition-colors hover:border-green-200 hover:bg-green-50/40">
                    <p className="text-[12px] font-semibold text-slate-700">🎁 Fidélisez vos clients</p>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-slate-400">
                      Envoyez des notifications et offres exclusives pour les fidéliser
                    </p>
                  </Link>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3 pt-20 text-center">
            <CreditCard className="h-10 w-10 text-slate-200" />
            <p className="text-[14px] text-slate-400">Sélectionnez ou créez une carte</p>
          </div>
        )}
      </div>

      {/* Create / Edit dialog */}
      <Dialog open={showCreate} onOpenChange={(o) => { if (!o) { setShowCreate(false); setEditingId(null); } }}>
        <DialogContent className="sm:max-w-[520px]">
          <div className="px-7 pt-7 pb-5 pr-14">
            <DialogTitle className="text-[16px] font-semibold text-slate-900">
              {editingId ? "Modifier la carte" : "Créer une carte"}
            </DialogTitle>
            <p className="mt-1 text-[12.5px] text-slate-400">Définissez le design et les règles de fidélité</p>
          </div>
          <div className="h-px bg-slate-100" />

          <div className="max-h-[65vh] overflow-y-auto px-7 py-6 space-y-6">
            <div className="space-y-2">
              <label className="text-[11.5px] font-semibold uppercase tracking-[0.07em] text-slate-400">Logo de l'établissement *</label>
              <p className="text-[11.5px] text-slate-400">Requis — c'est ce que vos clients verront en premier sur leur carte.</p>
              <div className="flex items-center gap-4">
                <div
                  onClick={() => logoFileRef.current?.click()}
                  className="flex-shrink-0 cursor-pointer overflow-hidden rounded-2xl border-2 border-dashed border-slate-200 bg-slate-50 flex items-center justify-center"
                  style={{ width: 56, height: 56 }}
                >
                  {logoPreview ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={logoPreview} alt="Logo" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                  ) : (
                    <Upload className="h-5 w-5 text-slate-300" />
                  )}
                </div>
                <div className="flex flex-col gap-1">
                  <Button variant="outline" size="sm" onClick={() => logoFileRef.current?.click()} disabled={logoUploading}>
                    {logoUploading ? "Envoi…" : logoPreview ? "Changer le logo" : "Choisir un logo"}
                  </Button>
                  <p className="text-[10.5px] text-slate-400">PNG, JPG · Carré recommandé</p>
                </div>
              </div>
              <input ref={logoFileRef} type="file" accept="image/*" className="hidden" onChange={handleLogoChange} />
            </div>

            <div className="space-y-2">
              <label className="text-[11.5px] font-semibold uppercase tracking-[0.07em] text-slate-400">Nom de la carte</label>
              <input className="h-[44px] w-full rounded-xl border border-slate-300 bg-white px-4 text-[14px] text-slate-900 shadow-sm placeholder:text-slate-400 outline-none transition focus:border-green-500 focus:ring-[3px] focus:ring-green-500/10"
                placeholder="ex: Carte Café, VIP Club..." value={form.name} onChange={(e) => patch({ name: e.target.value })} />
            </div>

            <div className="space-y-2">
              <label className="text-[11.5px] font-semibold uppercase tracking-[0.07em] text-slate-400">Message affiché sur la carte</label>
              <input className="h-[44px] w-full rounded-xl border border-slate-300 bg-white px-4 text-[14px] text-slate-900 shadow-sm placeholder:text-slate-400 outline-none transition focus:border-green-500 focus:ring-[3px] focus:ring-green-500/10"
                placeholder="ex: Merci de votre fidélité !" value={form.welcomeMessage} onChange={(e) => patch({ welcomeMessage: e.target.value })} />
            </div>

            <div className="space-y-2">
              <label className="text-[11.5px] font-semibold uppercase tracking-[0.07em] text-slate-400">Type de programme</label>
              <div className="grid grid-cols-2 gap-3">
                {(["stamps", "points"] as LoyaltyMode[]).map((mode) => {
                  const blocked = modeBlocked(mode);
                  return (
                    <button key={mode} type="button" onClick={() => !blocked && patch({ loyaltyMode: mode })} disabled={blocked}
                      title={blocked ? "Vous avez déjà une carte de ce type" : undefined}
                      className={`rounded-xl border py-3 text-[13px] font-medium transition-colors ${
                        blocked ? "border-slate-100 bg-slate-50 text-slate-300 cursor-not-allowed"
                        : form.loyaltyMode === mode ? "border-green-200 bg-green-50 text-green-700"
                        : "border-slate-200 bg-white text-slate-500 hover:border-slate-300"
                      }`}>
                      {mode === "stamps" ? "🎫 Tampons" : "⭐ Points"}
                      {blocked && <span className="ml-1 text-[10px]">(déjà créé)</span>}
                    </button>
                  );
                })}
              </div>
            </div>

            {form.loyaltyMode === "stamps" ? (
              <div className="space-y-2">
                <label className="text-[11.5px] font-semibold uppercase tracking-[0.07em] text-slate-400">Tampons pour une récompense</label>
                <input type="number" min={1} max={20}
                  className="h-[44px] w-full rounded-xl border border-slate-300 bg-white px-4 text-[14px] text-slate-900 shadow-sm outline-none transition focus:border-green-500 focus:ring-[3px] focus:ring-green-500/10"
                  value={form.stampsRequired || ""}
                  onChange={(e) => { const n = parseInt(e.target.value); patch({ stampsRequired: isNaN(n) ? 0 : n }); }}
                  onBlur={() => { if (!form.stampsRequired || form.stampsRequired < 1) patch({ stampsRequired: 1 }); else if (form.stampsRequired > 20) patch({ stampsRequired: 20 }); }} />
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="text-[11.5px] font-semibold uppercase tracking-[0.07em] text-slate-400">Points par euro</label>
                  <input type="number" min={1}
                    className="h-[44px] w-full rounded-xl border border-slate-300 bg-white px-4 text-[14px] text-slate-900 shadow-sm outline-none transition focus:border-green-500 focus:ring-[3px] focus:ring-green-500/10"
                    value={form.pointsPerEuro || ""}
                    onChange={(e) => { const n = parseInt(e.target.value); patch({ pointsPerEuro: isNaN(n) ? 0 : n }); }}
                    onBlur={() => { if (!form.pointsPerEuro || form.pointsPerEuro < 1) patch({ pointsPerEuro: 1 }); }} />
                </div>
                <div className="space-y-2">
                  <label className="text-[11.5px] font-semibold uppercase tracking-[0.07em] text-slate-400">Points de bienvenue</label>
                  <input type="number" min={0}
                    className="h-[44px] w-full rounded-xl border border-slate-300 bg-white px-4 text-[14px] text-slate-900 shadow-sm outline-none transition focus:border-green-500 focus:ring-[3px] focus:ring-green-500/10"
                    value={form.welcomePoints || ""}
                    onChange={(e) => { const n = parseInt(e.target.value); patch({ welcomePoints: isNaN(n) ? 0 : Math.max(0, n) }); }} />
                </div>
              </div>
            )}

            <div className="space-y-3">
              <div>
                <label className="text-[11.5px] font-semibold uppercase tracking-[0.07em] text-slate-400">Niveaux de fidélité</label>
                <p className="mt-1 text-[11px] text-slate-400">
                  {form.loyaltyMode === "stamps" ? "Passages par mois minimum pour chaque rang" : "Euros dépensés par mois minimum pour chaque rang"}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
                {([
                  { key: "silver" as const, emoji: "🥈", label: "Silver", color: "#94a3b8" },
                  { key: "gold" as const, emoji: "🥇", label: "Gold", color: "#f59e0b" },
                  { key: "platine" as const, emoji: "💎", label: "Platine", color: "#38bdf8" },
                ]).map(({ key, emoji, label, color }) => (
                  <div key={key} className="flex items-center gap-3 px-4 py-3 bg-white">
                    <span className="text-base">{emoji}</span>
                    <span className="text-[13px] font-medium text-slate-700 w-14">{label}</span>
                    <span className="text-[11px] text-slate-400 flex-1">≥</span>
                    <div className="flex items-center gap-1.5">
                      <input type="number" min={0}
                        className="h-8 w-20 rounded-lg border border-slate-200 px-2 text-[13px] text-slate-900 outline-none focus:border-green-400 text-right"
                        style={{ borderColor: color + "60" }}
                        value={form.rankThresholds[key] || ""}
                        onChange={(e) => { const n = parseInt(e.target.value); patch({ rankThresholds: { ...form.rankThresholds, [key]: isNaN(n) ? 0 : Math.max(0, n) } }); }} />
                      <span className="text-[11px] text-slate-400">{form.loyaltyMode === "stamps" ? "pass./mois" : "€/mois"}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Parrainage */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <label className="text-[11.5px] font-semibold uppercase tracking-[0.07em] text-slate-400">Programme de parrainage</label>
                  <p className="mt-0.5 text-[11px] text-slate-400">Le parrain reçoit un bonus quand son ami s&apos;inscrit</p>
                </div>
                <button
                  type="button"
                  onClick={() => patch({ referral: { ...form.referral, enabled: !form.referral.enabled } })}
                  className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ${form.referral.enabled ? "bg-green-500" : "bg-slate-200"}`}
                >
                  <span className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${form.referral.enabled ? "translate-x-5" : "translate-x-0"}`} />
                </button>
              </div>
              {form.referral.enabled && (
                <div className="rounded-xl border border-green-100 bg-green-50 p-4 space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-slate-500">Bonus du parrain</label>
                      <div className="flex items-center gap-2">
                        <input
                          type="number" min={1} max={50}
                          className="h-[38px] w-full rounded-lg border border-slate-200 bg-white px-3 text-[13px] text-slate-900 outline-none focus:border-green-400"
                          value={form.referral.referrerBonus || ""}
                          onChange={(e) => { const n = parseInt(e.target.value); patch({ referral: { ...form.referral, referrerBonus: isNaN(n) ? 0 : n } }); }}
                          onBlur={() => { if (!form.referral.referrerBonus || form.referral.referrerBonus < 1) patch({ referral: { ...form.referral, referrerBonus: 1 } }); else if (form.referral.referrerBonus > 50) patch({ referral: { ...form.referral, referrerBonus: 50 } }); }}
                        />
                        <span className="flex-shrink-0 text-[12px] text-slate-500">{form.loyaltyMode === "stamps" ? "🎫" : "⭐"}</span>
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-slate-500">Bonus du filleul</label>
                      <div className="flex items-center gap-2">
                        <input
                          type="number" min={0} max={50}
                          className="h-[38px] w-full rounded-lg border border-slate-200 bg-white px-3 text-[13px] text-slate-900 outline-none focus:border-green-400"
                          value={form.referral.referredBonus || ""}
                          onChange={(e) => { const n = parseInt(e.target.value); patch({ referral: { ...form.referral, referredBonus: isNaN(n) ? 0 : n } }); }}
                          onBlur={() => { if (!form.referral.referredBonus || form.referral.referredBonus < 0) patch({ referral: { ...form.referral, referredBonus: 0 } }); else if (form.referral.referredBonus > 50) patch({ referral: { ...form.referral, referredBonus: 50 } }); }}
                        />
                        <span className="flex-shrink-0 text-[12px] text-slate-500">{form.loyaltyMode === "stamps" ? "🎫" : "⭐"}</span>
                      </div>
                    </div>
                  </div>
                  <p className="text-[11px] text-green-600">
                    Le parrain reçoit {form.referral.referrerBonus || 1} {form.loyaltyMode === "stamps" ? "tampon(s)" : "point(s)"} à la première visite de son filleul.{" "}
                    {form.referral.referredBonus > 0 && (
                      <>Le filleul reçoit {form.referral.referredBonus} {form.loyaltyMode === "stamps" ? "tampon(s)" : "point(s)"}{form.loyaltyMode === "points" ? " en plus des points de bienvenue" : ""} dès son inscription.</>
                    )}
                  </p>
                </div>
              )}
            </div>

            <div className="space-y-3">
              <label className="text-[11.5px] font-semibold uppercase tracking-[0.07em] text-slate-400">Thème de la carte</label>

              {/* Live card preview */}
              <div className="flex justify-center py-1">
                <div className="relative w-[260px] h-[150px] rounded-2xl overflow-hidden shadow-xl select-none"
                  style={{ background: form.backgroundColor }}>
                  {form.stripPreset && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={imagePerso
                        ? `/api/settings/card-strip?v=${encodeURIComponent(form.stripPreset!.slice(7))}`
                        : stripImages.find((s) => s.id === form.stripPreset)?.file}
                      alt=""
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                  )}
                  <div className="absolute inset-0"
                    style={form.stripPreset
                      ? { background: `linear-gradient(to top, ${form.backgroundColor}f2, ${form.backgroundColor}55 45%, ${form.backgroundColor}88)` }
                      : { backgroundImage: "radial-gradient(circle at 70% 30%, white 0%, transparent 60%)", opacity: 0.05 }} />
                  <div className="absolute top-4 left-4 right-4 flex items-start justify-between">
                    <div>
                      <p className="text-[9px] font-semibold uppercase tracking-widest opacity-60" style={{ color: form.accentColor }}>Fidélité</p>
                      <p className="text-[13px] font-bold text-white leading-tight mt-0.5">{form.name || "Nom de la carte"}</p>
                    </div>
                    <div className="h-8 w-8 rounded-full flex items-center justify-center" style={{ background: form.accentColor + "25", border: `1.5px solid ${form.accentColor}50` }}>
                      <CreditCard className="h-4 w-4" style={{ color: form.accentColor }} />
                    </div>
                  </div>
                  {form.loyaltyMode === "stamps" ? (
                    <div className="absolute bottom-4 left-4 right-4">
                      <div className="flex gap-1.5 flex-wrap">
                        {Array.from({ length: Math.min(form.stampsRequired, 10) }).map((_, i) => (
                          <div key={i} className="h-4 w-4 rounded-full border"
                            style={{ borderColor: form.accentColor, background: i < 3 ? form.accentColor : "transparent" }} />
                        ))}
                      </div>
                      <p className="mt-1.5 text-[9px] opacity-50 text-white">3 / {form.stampsRequired} tampons</p>
                    </div>
                  ) : (
                    <div className="absolute bottom-4 left-4 right-4">
                      <p className="text-[22px] font-bold" style={{ color: form.accentColor }}>1 250</p>
                      <p className="text-[9px] opacity-50 text-white">points cumulés</p>
                    </div>
                  )}
                </div>
              </div>

              {/* Image de bannière (optionnel) */}
              <div className="space-y-1.5">
                <p className="text-[10px] text-slate-400">Image de la carte (optionnel)</p>
                <div className="grid grid-cols-6 gap-1.5">
                  <button type="button"
                    onClick={() => patch({ stripPreset: undefined })}
                    title="Aucune — dégradé dynamique"
                    className="relative flex flex-col items-center gap-1 rounded-xl overflow-hidden transition-all"
                    style={{ outline: !form.stripPreset ? "2px solid #16a34a" : "2px solid transparent", outlineOffset: "1px" }}>
                    <div className="w-full h-11 flex items-center justify-center bg-slate-100">
                      <span className="text-[9px] text-slate-400">Aucune</span>
                    </div>
                    <span className="text-[8px] text-slate-400 pb-0.5 leading-none">Dynamique</span>
                  </button>
                  {stripImages.map((img) => {
                    const selected = form.stripPreset === img.id;
                    return (
                      <button key={img.id} type="button"
                        onClick={() => patch({ stripPreset: img.id })}
                        title={img.name}
                        className="relative flex flex-col items-center gap-1 rounded-xl overflow-hidden transition-all"
                        style={{ outline: selected ? "2px solid #16a34a" : "2px solid transparent", outlineOffset: "1px" }}>
                        <div className="w-full h-11 relative overflow-hidden">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={img.file} alt={img.name} className="h-full w-full object-cover" />
                        </div>
                        <span className="text-[8px] text-slate-400 pb-0.5 leading-none text-center px-0.5">{img.name}</span>
                      </button>
                    );
                  })}

                  {/* Son image à soi. Dernière tuile, à côté des propositions :
                      c'est une option de plus, pas un réglage à part. */}
                  <button type="button"
                    onClick={() => stripFileRef.current?.click()}
                    disabled={stripUploading}
                    title={imagePerso ? "Changer mon image" : "Envoyer ma propre image"}
                    className="relative flex flex-col items-center gap-1 rounded-xl overflow-hidden transition-all disabled:opacity-60"
                    style={{ outline: imagePerso ? "2px solid #16a34a" : "2px solid transparent", outlineOffset: "1px" }}>
                    <div className="w-full h-11 relative overflow-hidden bg-slate-100 flex items-center justify-center">
                      {stripUploading ? (
                        <span className="text-[8px] text-slate-400">Envoi…</span>
                      ) : imagePerso ? (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          src={`/api/settings/card-strip?v=${encodeURIComponent(form.stripPreset!.slice(7))}`}
                          alt="Mon image" className="h-full w-full object-cover" />
                      ) : (
                        <Upload className="h-3.5 w-3.5 text-slate-300" />
                      )}
                    </div>
                    <span className="text-[8px] text-slate-400 pb-0.5 leading-none text-center px-0.5">Mon image</span>
                  </button>
                </div>
                <input ref={stripFileRef} type="file" accept="image/*" className="hidden" onChange={handleStripChange} />
                {imagePerso && (
                  <p className="text-[9px] text-slate-400">
                    Votre image est recadrée automatiquement au format de la bannière.
                  </p>
                )}
              </div>

              {/* Preset grid */}
              <div className="grid grid-cols-6 gap-1.5">
                {colorPresets.map((p) => {
                  const selected = form.backgroundColor === p.bg && form.accentColor === p.accent;
                  return (
                    <button key={p.name} type="button"
                      onClick={() => patch({ backgroundColor: p.bg, accentColor: p.accent })}
                      title={p.name}
                      className="relative flex flex-col items-center gap-1 rounded-xl overflow-hidden transition-all"
                      style={{ outline: selected ? `2px solid ${p.accent}` : "2px solid transparent", outlineOffset: "1px" }}>
                      <div className="w-full h-8 relative" style={{ background: p.bg }}>
                        <div className="absolute bottom-1 left-0 right-0 flex justify-center gap-0.5">
                          {[0,1,2].map((i) => (
                            <div key={i} className="h-1.5 w-1.5 rounded-full"
                              style={{ background: i < 2 ? p.accent : p.accent + "40" }} />
                          ))}
                        </div>
                      </div>
                      <span className="text-[8px] text-slate-400 pb-0.5 leading-none">{p.name}</span>
                    </button>
                  );
                })}
              </div>

              {/* Custom colors */}
              <div className="grid grid-cols-2 gap-3 pt-1">
                <div>
                  <p className="text-[10px] text-slate-400 mb-1">Fond</p>
                  <div className="flex items-center gap-2">
                    <input type="color" value={form.backgroundColor} onChange={(e) => patch({ backgroundColor: e.target.value })} className="h-8 w-8 cursor-pointer rounded-lg border border-slate-200 p-0.5" />
                    <Input value={form.backgroundColor} onChange={(e) => patch({ backgroundColor: e.target.value })} className="font-mono text-xs" />
                  </div>
                </div>
                <div>
                  <p className="text-[10px] text-slate-400 mb-1">Accent</p>
                  <div className="flex items-center gap-2">
                    <input type="color" value={form.accentColor} onChange={(e) => patch({ accentColor: e.target.value })} className="h-8 w-8 cursor-pointer rounded-lg border border-slate-200 p-0.5" />
                    <Input value={form.accentColor} onChange={(e) => patch({ accentColor: e.target.value })} className="font-mono text-xs" />
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="h-px bg-slate-100" />
          <div className="flex justify-end gap-2 px-7 py-5">
            <Button variant="secondary" onClick={() => { setShowCreate(false); setEditingId(null); }}>Annuler</Button>
            <Button onClick={handleSave} disabled={!form.name.trim() || !settings.logoUrl}>
              {saved ? <><Check className="mr-1.5 h-4 w-4" />Sauvegardé</> : editingId ? "Sauvegarder" : "Créer la carte"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Modale de prévention : suppression de carte ── */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setDeleteTarget(null)}>
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-red-50">
                <Trash2 className="h-5 w-5 text-red-500" />
              </div>
              <p className="text-[16px] font-bold text-slate-900">
                Supprimer la carte « {deleteTarget.name} » ?
              </p>
            </div>

            {deleteTargetClients > 0 ? (
              <div className="mt-4 rounded-xl border border-red-100 bg-red-50/70 px-4 py-3">
                <p className="text-[13.5px] font-semibold text-red-800">
                  ⚠️ {deleteTargetClients} client{deleteTargetClients > 1 ? "s" : ""} utilise{deleteTargetClients > 1 ? "nt" : ""} cette carte
                </p>
                <p className="mt-1 text-[12.5px] leading-relaxed text-red-700/80">
                  Leurs tampons, points et points de parrainage seront <strong>définitivement
                  perdus</strong>, et leur carte Apple/Google Wallet cessera de fonctionner.
                  Cette action est irréversible.
                </p>
              </div>
            ) : (
              <p className="mt-4 text-[13px] text-slate-500">
                Aucun client n'utilise cette carte. La suppression est sans conséquence.
              </p>
            )}

            <div className="mt-5 flex gap-2">
              <Button variant="secondary" className="flex-1" onClick={() => setDeleteTarget(null)}>
                Annuler
              </Button>
              <button
                onClick={confirmDelete}
                className="flex-1 rounded-xl bg-red-600 px-4 py-2 text-[13.5px] font-semibold text-white hover:bg-red-700 transition-colors"
              >
                {deleteTargetClients > 0 ? `Supprimer (${deleteTargetClients} client${deleteTargetClients > 1 ? "s" : ""} impacté${deleteTargetClients > 1 ? "s" : ""})` : "Supprimer"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
