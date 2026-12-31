import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import type { TouchEvent } from "react";
import type { LucideIcon } from "lucide-react";
import type { Session } from "@supabase/supabase-js";
import { Plus, Home, PieChart as PieIcon, ListChecks, Settings, Users, Download, WifiOff, Loader2 } from "lucide-react";
import { toast } from "./Toast";
import { supabase } from "../lib/supabaseClient";
import {
  fetchTransactions,
  insertTransaction,
  updateTransaction,
  deleteTransactionById,
  deleteTransactionsByMode,
  fetchMembers,
  insertMember,
  deleteMemberById,
  fetchBudgets,
  upsertBudget,
  deleteBudgetById,
  fetchCategories,
  fetchFamilyCategories,
  insertCategory,
  updateCategory,
  deleteCategory,
  reorderCategories,
  fetchMyFamily,
  createFamily,
  fetchJoinCode,
  regenerateJoinCode,
  joinFamilyByCode,
  leaveFamily,
  removeFamilyMember,
  updateMyFamilyAvatar,
  updateMyFamilyName,
  uploadProfileAvatar,
  deleteProfileAvatar,
  linkMemberToAccount,
  unlinkMemberFromAccount,
} from "../lib/financeApi";
import { nameFromEmail } from "../lib/appUtils";
import type {
  Budget,
  Category,
  CategoryDraft,
  FamilyState,
  Member,
  Mode,
  TabId,
  Transaction,
  TransactionDraft,
} from "../lib/types";
import { ProfileAvatar, LoadingSkeleton } from "./ui";
import { CropSheet, ProfileSheet, TxDetailSheet, OnboardingSheet } from "./Sheets";
import { QuickAddSheet } from "./QuickAddSheet";
import { TabBeranda, TabTransaksi, TabGrafik, TabPengaturan } from "./Tabs";

interface BeforeInstallPromptEventShim extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

interface BqFinanceAppProps {
  session: Session;
}

function errMsg(e: unknown): string {
  const m = (e as { message?: string })?.message || "";
  const clean = m.replace(/^Database error saving new session[: ]*/i, "").trim();
  return clean || "Terjadi kesalahan. Coba lagi.";
}

function dedupeCategoriesWith(rows: Category[]): Category[] {
  const map = new Map<string, Category>();
  for (const c of rows) {
    const key = c.type + "|" + c.label.toLowerCase();
    const prev = map.get(key);
    if (!prev) map.set(key, c);
    else if (c.familyId && !prev.familyId) map.set(key, c);
  }
  return Array.from(map.values());
}

function profileKeys(userId: string) {
  return {
    name: "bqfinance_name_" + userId,
    avatar: "bqfinance_avatar_" + userId,
    // Penanda "perubahan ini belum sampai ke server". Tanpa ini, hydrate akan
    // menimpa input pengguna dengan nilai server yang lama begitu penulisan
    // gagal — persis gejala yang dilaporkan (nama/foto balik lagi).
    pendingName: "bqfinance_pending_name_" + userId,
    pendingAvatar: "bqfinance_pending_avatar_" + userId,
  };
}

export default function BqFinanceApp({ session }: BqFinanceAppProps) {
  const userId = session.user.id;
  const userEmail = session.user.email || "";

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [pullActive, setPullActive] = useState(false);
  const [pullDistance, setPullDistance] = useState(0);
  const [pullHeight, setPullHeight] = useState(0);
  const [mode, setMode] = useState<Mode>(() =>
    localStorage.getItem("bqfinance_mode") === "keluarga" ? "keluarga" : "pribadi"
  );
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [budgets, setBudgets] = useState<Budget[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [familyCategories, setFamilyCategories] = useState<Category[]>([]);
  const [family, setFamily] = useState<FamilyState | null>(null);
  const [joinCode, setJoinCode] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>("beranda");
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [detailTx, setDetailTx] = useState<Transaction | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    localStorage.getItem("bq_finance_theme") === "dark" ? "dark" : "light"
  );
  const [avatar, setAvatar] = useState<string | null>(() => localStorage.getItem("bqfinance_avatar_" + userId) || null);
  const [displayName, setDisplayName] = useState(
    () => localStorage.getItem("bqfinance_name_" + userId) || nameFromEmail(userEmail)
  );
  const [cropSrc, setCropSrc] = useState<string | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(() => !localStorage.getItem("bqfinance_onboarded_" + userId));
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEventShim | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(() => (typeof navigator !== "undefined" ? navigator.onLine : true));
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pullRef = useRef<number | null>(null);
  const autoPushedRef = useRef<{ name?: string; avatarUrl?: string | null }>({});
  // Nilai foto profil lokal terakhir (opsional-override); dipakai untuk
  // menambal fam.members dari fetch yang datangnya terlambat / terlalu basi.
  const ownAvatarRef = useRef<string | null | undefined>(localStorage.getItem("bqfinance_avatar_" + userId) || null);
  // Jumlah unggah/hapus foto yang sedang berjalan; selama > 0,
  // hydrateOwnProfile tidak boleh menyentuh avatar karena data server di dalam
  // fam pasti lebih lama dari nilai optimis. (Counter, bukan boolean, supaya
  // unggah beruntun tidak melepas guard saat yang pertama selesai.)
  const avatarBusyRef = useRef(0);
  // Waktu (ms) tulisan foto lokal terakhir; fetch yang dimulai sebelum ini
  // dianggap basi dan tidak boleh menimpa foto lokal.
  const avatarWriteAtRef = useRef(0);

  const isStandalone =
    typeof window !== "undefined" &&
    (window.matchMedia("(display-mode: standalone)").matches ||
      window.matchMedia("(display-mode: minimal-ui)").matches ||
      window.matchMedia("(display-mode: fullscreen)").matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone);

  function cacheLocal(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Kuota localStorage penuh (foto besar) atau storage diblokir.
      // Abaikan saja: server tetap sumber kebenaran.
    }
  }

  function clearLocal(key: string) {
    try {
      localStorage.removeItem(key);
    } catch {
      // abaikan
    }
  }

  /** Terapkan foto profil lokal dan catat nilainya supaya fetch basi bisa ditambal. */
  function updateOwnAvatar(value: string | null) {
    ownAvatarRef.current = value;
    setAvatar(value);
  }

  const syncFamilyAvatar = useCallback(
    (avatarUrl: string | null) => {
      setFamily((prev) => {
        if (!prev) return prev;
        let changed = false;
        const members = prev.members.map((fm) => {
          if (fm.userId !== userId || fm.avatarUrl === avatarUrl) return fm;
          changed = true;
          return { ...fm, avatarUrl };
        });
        return changed ? { ...prev, members } : prev;
      });
    },
    [userId]
  );

  /**
   * Server adalah sumber kebenaran untuk nama & foto profil sendiri; localStorage
   * hanya cache offline. Tanpa ini, nilai yang benar-benar ada di server akan
   * tertimpa default begitu localStorage kosong (ganti perangkat, ganti origin,
   * atau storage iOS di-evict).
   *
   * Kecuali: bila ada penanda pending, nilai lokal menang dan dicoba dikirim ulang.
   */
  const hydrateOwnProfile = useCallback(
    (fam: FamilyState | null, opts?: { force?: boolean; dataAt?: number }) => {
      if (!fam) return;
      const self = fam.members.find((m) => m.userId === userId);
      if (!self) return;

      const k = profileKeys(userId);
      const localName = localStorage.getItem(k.name) || "";
      const localAvatar = localStorage.getItem(k.avatar) || null;
      const serverName = (self.displayName || "").trim();
      const serverAvatar = self.avatarUrl || null;
      const force = opts?.force === true;

      // undefined = tidak ada yang tertunda, null = tertunda hapus foto.
      const rawPendingName = localStorage.getItem(k.pendingName);
      const rawPendingAvatar = localStorage.getItem(k.pendingAvatar);
      let pendingName: string | null | undefined;
      let pendingAvatar: string | null | undefined;
      try {
        pendingName = rawPendingName === null ? undefined : JSON.parse(rawPendingName);
      } catch {
        pendingName = undefined;
      }
      try {
        pendingAvatar = rawPendingAvatar === null ? undefined : JSON.parse(rawPendingAvatar);
      } catch {
        pendingAvatar = undefined;
      }

      const tryPushName = (value: string) => {
        if (!force && autoPushedRef.current.name === value) return;
        autoPushedRef.current.name = value;
        updateMyFamilyName(value)
          .then(() => clearLocal(k.pendingName))
          .catch(() =>
            toast.error("Nama belum tersimpan di server. Tarik-turun layar untuk mencoba lagi.")
          );
      };

      const tryPushAvatar = (value: string | null) => {
        if (!force && autoPushedRef.current.avatarUrl === value) return;
        autoPushedRef.current.avatarUrl = value;
        // Fetch yang sudah berjalan sebelum push ini dianggap basi.
        avatarWriteAtRef.current = Date.now();
        updateMyFamilyAvatar(value)
          .then(() => clearLocal(k.pendingAvatar))
          .catch(() =>
            toast.error("Foto belum tersimpan di server. Tarik-turun layar untuk mencoba lagi.")
          );
      };

      if (pendingName !== undefined && pendingName !== null && pendingName !== serverName) {
        setDisplayName(pendingName);
        tryPushName(pendingName);
      } else if (serverName) {
        setDisplayName(serverName);
        autoPushedRef.current.name = serverName;
        if (pendingName !== undefined) clearLocal(k.pendingName);
        if (serverName !== localName) cacheLocal(k.name, serverName);
      } else if (localName) {
        setDisplayName(localName);
      }

      // Server belum punya nilai tapi kita punya nilai lokal (mis. sedang offline
      // saat mengganti nama, atau baru gabung keluarga). Coba kirim supaya anggota
      // lain ikut melihat. Dicatat sebelum dipanggil supaya polling latar belakang
      // tidak menumpuk kegagalan; tarik-turun layar meresetnya untuk mencoba lagi.
      if (pendingName === undefined && !serverName && localName) tryPushName(localName);

      // Avatar punya jendela race sendiri: selama unggah/hapus foto berjalan, data
      // server pasti lebih lama dari nilai optimis di layar; begitu juga bila fetch
      // dimulai sebelum tulisan lokal terakhir (respons basi). Dalam kedua kasus,
      // biarkan nilai lokal menang — jangan sentuh avatar sama sekali.
      const dataAt = opts?.dataAt;
      if (avatarBusyRef.current || (dataAt !== undefined && dataAt <= avatarWriteAtRef.current)) return;

      if (pendingAvatar !== undefined && pendingAvatar !== serverAvatar) {
        updateOwnAvatar(pendingAvatar);
        syncFamilyAvatar(pendingAvatar);
        tryPushAvatar(pendingAvatar);
      } else if (serverAvatar) {
        updateOwnAvatar(serverAvatar);
        autoPushedRef.current.avatarUrl = serverAvatar;
        if (pendingAvatar !== undefined) clearLocal(k.pendingAvatar);
        if (serverAvatar !== localAvatar) cacheLocal(k.avatar, serverAvatar);
      } else {
        // Server kosong: pertahankan apa adanya (bisa null bila memang dihapus).
        // Jangan sentuh autoPushedRef di sini — tryPushAvatar-lah yang menandainya.
        updateOwnAvatar(localAvatar);
        syncFamilyAvatar(localAvatar);
        if (pendingAvatar !== undefined) clearLocal(k.pendingAvatar);
      }

      if (pendingAvatar === undefined && !serverAvatar && localAvatar) tryPushAvatar(localAvatar);
    },
    [userId, syncFamilyAvatar]
  );

  /**
   * Fetch yang dimulai sebelum tulisan foto lokal terakhir bisa mengembalikan
   * foto lama di fam.members; timpa baris milik sendiri dengan nilai lokal
   * supaya kartu label tidak ikut mundur.
   */
  const patchOwnMemberAvatar = useCallback(
    (fam: FamilyState | null, dataAt: number): FamilyState | null => {
      if (!fam) return fam;
      const value = ownAvatarRef.current;
      if (value === undefined) return fam;
      if (!avatarBusyRef.current && dataAt > avatarWriteAtRef.current) return fam;
      let changed = false;
      const members = fam.members.map((m) => {
        if (m.userId !== userId || m.avatarUrl === value) return m;
        changed = true;
        return { ...m, avatarUrl: value };
      });
      return changed ? { ...fam, members } : fam;
    },
    [userId]
  );

  const loadData = useCallback(async () => {
    try {
      // Dicatat SEBELUM fetch supaya respons basi bisa dikenali lalu ditambal.
      const dataAt = Date.now();
      const fam = await fetchMyFamily();
      let code: string | null = null;
      if (fam) {
        try {
          code = await fetchJoinCode(fam.family.id);
        } catch (e) {
          console.error(e);
        }
      }
      const famId = fam ? fam.family.id : null;
      const [tx, mem, bdgt, cats, famCats] = await Promise.all([
        fetchTransactions(),
        fetchMembers(userId, famId),
        fetchBudgets(),
        fetchCategories(),
        famId ? fetchFamilyCategories(famId) : Promise.resolve<Category[]>([]),
      ]);
      const famFinal = patchOwnMemberAvatar(fam, dataAt);
      setFamily(famFinal);
      setJoinCode(code);
      setTransactions(tx);
      setMembers(mem);
      setBudgets(bdgt);
      setCategories(cats);
      setFamilyCategories(famCats);
      hydrateOwnProfile(famFinal, { force: true, dataAt });
      setLoadError("");
      return true;
    } catch (e) {
      console.error(e);
      setLoadError("Gagal memuat data. Periksa koneksi atau konfigurasi Supabase.");
      return false;
    }
  }, [userId, hydrateOwnProfile, patchOwnMemberAvatar]);

  useEffect(() => {
    let mounted = true;
    (async () => {
      if (!mounted) return;
      await loadData();
      if (mounted) setLoading(false);
    })();
    return () => {
      mounted = false;
    };
  }, [loadData]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    await loadData();
    setRefreshing(false);
  }, [loadData]);

  const refreshFamily = useCallback(async () => {
    try {
      const dataAt = Date.now();
      const fam = await fetchMyFamily();
      let code: string | null = null;
      if (fam) {
        try {
          code = await fetchJoinCode(fam.family.id);
        } catch (e) {
          console.error(e);
        }
      }
      const famFinal = patchOwnMemberAvatar(fam, dataAt);
      setFamily(famFinal);
      setJoinCode(code);
      hydrateOwnProfile(famFinal, { dataAt });
    } catch (e) {
      console.error(e);
    }
  }, [hydrateOwnProfile, patchOwnMemberAvatar]);

  const familyRefreshBusy = useRef(false);
  useEffect(() => {
    if (activeTab !== "pengaturan") return;
    const doRefresh = async () => {
      if (familyRefreshBusy.current) return;
      familyRefreshBusy.current = true;
      try {
        await refreshFamily();
      } finally {
        familyRefreshBusy.current = false;
      }
    };
    doRefresh();
    const id = setInterval(doRefresh, 5000);
    return () => clearInterval(id);
  }, [activeTab, refreshFamily]);

  const familyId = family?.family.id ?? null;
  const displayCategories = mode === "keluarga" ? familyCategories : categories;

  // Dipisah dari refreshFamily supaya kegagalan memuat label anggota tidak
  // ikut menggagalkan pembaruan data keluarga, dan tiap realtime event hanya
  // memuat ulang tabel yang benar-benar berubah.
  const refreshMemberLabels = useCallback(async () => {
    try {
      const mem = await fetchMembers(userId, familyId);
      setMembers(mem);
    } catch (e) {
      console.error(e);
    }
  }, [userId, familyId]);

  useEffect(() => {
    if (!familyId) return;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    try {
      channel = supabase
        .channel("family-live-" + familyId)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "family_members", filter: "family_id=eq." + familyId },
          () => refreshFamily()
        )
        // Tabel members ikut didengarkan supaya label anggota yang tertaut ke
        // akun ikut ter-update live di perangkat anggota lain.
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "members", filter: "family_id=eq." + familyId },
          () => refreshMemberLabels()
        )
        .subscribe((status) => {
          // Dulu status dibuang, jadi kegagalan subscribe tidak pernah terlihat
          // dan anggota lain hanya melihat perubahan lewat polling tab Pengaturan.
          if (status === "SUBSCRIBED") return;
          if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
            toast.error("Sinkronisasi keluarga terputus. Perubahan mungkin belum terlihat di perangkat lain.");
          }
        });
    } catch (e) {
      console.error("realtime subscribe failed:", e);
    }
    return () => {
      if (channel) supabase.removeChannel(channel);
    };
  }, [familyId, refreshFamily, refreshMemberLabels]);

  // Realtime bisa gagal saat perangkat lama tertidur. Saat kembali terlihat,
  // ambil data terbaru supaya tidak menampilkan profil yang sudah basi.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      refreshFamily();
      refreshMemberLabels();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refreshFamily, refreshMemberLabels]);

  const onPullStart = useCallback((e: TouchEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    if (!el || el.scrollTop > 0) return;
    pullRef.current = e.touches[0].clientY;
    setPullActive(true);
    setPullDistance(0);
  }, []);

  const onPullMove = useCallback((e: TouchEvent<HTMLDivElement>) => {
    if (!pullRef.current) return;
    const el = scrollRef.current;
    if (!el || el.scrollTop > 0) {
      setPullDistance(0);
      return;
    }
    const delta = e.touches[0].clientY - pullRef.current;
    if (delta > 0) {
      const dist = Math.min(delta * 0.45, 80);
      setPullDistance(dist);
      setPullHeight(dist);
    } else {
      setPullDistance(0);
      setPullHeight(0);
    }
  }, []);

  const onPullEnd = useCallback(() => {
    pullRef.current = null;
    if (pullDistance > 52) {
      setPullHeight(46);
      setPullActive(true);
      handleRefresh().then(() => {
        setPullDistance(0);
        setPullHeight(0);
        setPullActive(false);
      });
    } else {
      setPullDistance(0);
      setPullHeight(0);
      setPullActive(false);
    }
  }, [pullDistance, handleRefresh]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("bq_finance_theme", theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "dark" ? "#121212" : "#00ab6b");
  }, [theme]);

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as BeforeInstallPromptEventShim);
    };
    const onInstalled = () => setInstallEvent(null);
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);
  const modeTx = useMemo(() => transactions.filter((t) => t.mode === mode), [transactions, mode]);
  const modeBudgets = useMemo(() => budgets.filter((b) => b.mode === mode), [budgets, mode]);

  const handleSaveTransaction = useCallback(
    async (draft: TransactionDraft) => {
      if (draft.mode === "keluarga" && !family) {
        toast.error("Buat atau gabung keluarga dulu lewat menu Pengaturan.");
        return;
      }
      setSaving(true);
      try {
        if (editingTx) {
          const updated = await updateTransaction(editingTx.id, draft);
          setTransactions((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
        } else {
          const tx = await insertTransaction(userId, family ? family.family.id : null, draft);
          setTransactions((prev) => [tx, ...prev]);
        }
        setQuickAddOpen(false);
        setEditingTx(null);
      } catch (e) {
        console.error(e);
        toast.error("Gagal menyimpan transaksi. Coba lagi.");
      } finally {
        setSaving(false);
      }
    },
    [userId, editingTx, family]
  );

  const openQuickAdd = useCallback(() => {
    setEditingTx(null);
    setQuickAddOpen(true);
  }, []);

  const openQuickEdit = useCallback((tx: Transaction) => {
    setDetailTx(null);
    setEditingTx(tx);
    setQuickAddOpen(true);
  }, []);

  const openTxDetail = useCallback((tx: Transaction) => {
    setDetailTx(tx);
  }, []);

  const handleEditFromDetail = useCallback((tx: Transaction) => {
    setDetailTx(null);
    setEditingTx(tx);
    setQuickAddOpen(true);
  }, []);

  const handleDeleteTransaction = useCallback(
    async (id: string) => {
      const target = transactions.find((t) => t.id === id);
      const prev = transactions;
      setTransactions((p) => p.filter((t) => t.id !== id));
      try {
        await deleteTransactionById(id);
        if (target) {
          toast.success("Transaksi dihapus", {
            duration: 5000,
            action: {
              label: "Urungkan",
              onClick: async () => {
                try {
                  const restored = await insertTransaction(
                    userId,
                    target.mode === "keluarga" ? target.familyId : null,
                    {
                      mode: target.mode,
                      type: target.type,
                      amount: target.amount,
                      category: target.category,
                      note: target.note || "",
                      date: target.date,
                      memberId: target.memberId,
                    }
                  );
                  setTransactions((p) => [...p, restored]);
                  toast.success("Transaksi dikembalikan");
                } catch (e) {
                  console.error(e);
                  toast.error("Gagal mengembalikan transaksi.");
                }
              },
            },
          });
        }
      } catch (e) {
        console.error(e);
        setTransactions(prev);
        toast.error("Gagal menghapus transaksi.");
      }
    },
    [transactions, userId]
  );

  const handleDeleteFromDetail = useCallback(
    (id: string) => {
      setDetailTx(null);
      handleDeleteTransaction(id);
    },
    [handleDeleteTransaction]
  );

  const handleClearData = useCallback(async () => {
    const prev = transactions;
    setTransactions((p) => p.filter((t) => t.mode !== mode));
    try {
      await deleteTransactionsByMode(userId, family ? family.family.id : null, mode);
    } catch (e) {
      console.error(e);
      setTransactions(prev);
      toast.error("Gagal menghapus data.");
    }
  }, [transactions, mode, userId, family]);

  const handleAddMember = useCallback(
    async (name: string, color: string) => {
      if (!name || !name.trim()) return;
      try {
        const m = await insertMember(userId, family ? family.family.id : null, name.trim(), color, false);
        setMembers((prev) => [...prev, m]);
      } catch (e) {
        console.error(e);
        toast.error("Gagal menambah anggota.");
      }
    },
    [userId, family]
  );

  const handleDeleteMember = useCallback(
    async (id: string) => {
      const prev = members;
      setMembers((p) => p.filter((m) => m.id !== id));
      try {
        await deleteMemberById(id);
      } catch (e) {
        console.error(e);
        setMembers(prev);
        toast.error("Gagal menghapus anggota.");
      }
    },
    [members]
  );

  const handleLinkMember = useCallback(
    async (id: string, targetUserId?: string) => {
      try {
        await linkMemberToAccount(id, targetUserId);
        await refreshMemberLabels();
        toast.success(targetUserId && targetUserId !== userId ? "Tautan anggota diperbarui." : "Anggota ditautkan ke akunmu.");
      } catch {
        toast.error("Gagal menautkan anggota. Coba lagi.");
      }
    },
    [refreshMemberLabels, userId]
  );

  const handleUnlinkMember = useCallback(async (id: string) => {
    try {
      await unlinkMemberFromAccount(id);
      await refreshMemberLabels();
      toast.success("Tautan anggota dilepas.");
    } catch {
      toast.error("Gagal melepas tautan. Coba lagi.");
    }
  }, [refreshMemberLabels]);

  const handleSaveBudget = useCallback(
    async (category: string, amount: number) => {
      if (!category || !amount || amount <= 0) return;
      try {
        const b = await upsertBudget(userId, family ? family.family.id : null, { mode, category, amount });
        setBudgets((prev) => {
          const rest = prev.filter((x) => !(x.mode === mode && x.category === category));
          return [...rest, b];
        });
      } catch (e) {
        console.error(e);
        toast.error("Gagal menyimpan anggaran.");
      }
    },
    [userId, mode, family]
  );

  const handleDeleteBudget = useCallback(
    async (id: string) => {
      const prev = budgets;
      setBudgets((p) => p.filter((b) => b.id !== id));
      try {
        await deleteBudgetById(id);
      } catch (e) {
        console.error(e);
        setBudgets(prev);
        toast.error("Gagal menghapus anggaran.");
      }
    },
    [budgets]
  );

  const handleAddCategory = useCallback(
    async (draft: CategoryDraft) => {
      if (!draft || !draft.label || !draft.label.trim()) return;
      const isFamilyMode = mode === "keluarga" && !!family;
      const target = isFamilyMode ? familyCategories : categories;
      try {
        const cats = await insertCategory(
          userId,
          isFamilyMode ? family.family.id : null,
          { ...draft, label: draft.label.trim() },
          target
        );
        if (cats.familyId) {
          setFamilyCategories((prev) => dedupeCategoriesWith([...prev, cats]));
        } else {
          setCategories((prev) => dedupeCategoriesWith([...prev, cats]));
        }
      } catch (e) {
        console.error(e);
        toast.error("Gagal menambah kategori.");
      }
    },
    [userId, categories, familyCategories, mode, family]
  );

  const handleUpdateCategory = useCallback(
    async (id: string, fields: { label: string; icon: string; color: string }) => {
      const isFam = familyCategories.some((c) => c.id === id);
      const setter = isFam ? setFamilyCategories : setCategories;
      const prev = isFam ? familyCategories : categories;
      try {
        const updated = await updateCategory(id, {
          label: fields.label.trim(),
          icon: fields.icon,
          color: fields.color,
        });
        setter((p) => p.map((c) => (c.id === id ? updated : c)));
      } catch (e) {
        console.error(e);
        setter(prev);
        toast.error("Gagal mengubah kategori.");
      }
    },
    [categories, familyCategories]
  );

  const handleDeleteCategory = useCallback(
    async (id: string) => {
      const isFam = familyCategories.some((c) => c.id === id);
      const setter = isFam ? setFamilyCategories : setCategories;
      const prev = isFam ? familyCategories : categories;
      const next = prev.filter((c) => c.id !== id);
      setter(next);
      try {
        await deleteCategory(id);
      } catch (e) {
        console.error(e);
        setter(prev);
        toast.error("Gagal menghapus kategori.");
      }
    },
    [categories, familyCategories]
  );

  const handleReorderCategories = useCallback(
    async (orderedIds: string[]) => {
      const isFamilyMode = mode === "keluarga" && !!family;
      const setter = isFamilyMode ? setFamilyCategories : setCategories;
      try {
        await reorderCategories(orderedIds);
        setter((prev) => {
          const byId = new Map(prev.map((c) => [c.id, c]));
          const ordered = orderedIds.map((id) => byId.get(id)).filter(Boolean) as Category[];
          const rest = prev.filter((c) => !orderedIds.includes(c.id));
          return [...ordered, ...rest];
        });
      } catch (e) {
        console.error(e);
        toast.error("Gagal menyusun ulang kategori.");
      }
    },
    [mode, family]
  );

  const pushProfileToFamily = useCallback(() => {
    const k = profileKeys(userId);
    cacheLocal(k.pendingName, JSON.stringify(displayName));
    cacheLocal(k.pendingAvatar, JSON.stringify(avatar));
    return Promise.all([
      updateMyFamilyName(displayName),
      updateMyFamilyAvatar(avatar),
    ])
      .then(() => {
        clearLocal(k.pendingName);
        clearLocal(k.pendingAvatar);
      })
      .catch(() =>
        toast.error("Profil belum tersinkron ke keluarga. Tarik-turun layar untuk mencoba lagi.")
      );
  }, [displayName, avatar, userId]);

  const handleCreateFamily = useCallback(async () => {
    try {
      const fam = await createFamily();
      await pushProfileToFamily();
      await loadData();
      const code = await fetchJoinCode(fam.id);
      setJoinCode(code);
      toast.success("Keluarga dibuat. Bagikan kode undangan ke anggota keluargamu.");
      return true;
    } catch (e) {
      console.error(e);
      toast.error(errMsg(e));
      return false;
    }
  }, [loadData, pushProfileToFamily]);

  const handleJoinFamily = useCallback(
    async (code: string): Promise<boolean> => {
      try {
        const famId = await joinFamilyByCode(code.trim());
        await pushProfileToFamily();
        await loadData();
        const c = await fetchJoinCode(famId);
        setJoinCode(c);
        toast.success("Berhasil bergabung ke keluarga!");
        return true;
      } catch (e) {
        console.error(e);
        toast.error(errMsg(e));
        return false;
      }
    },
    [loadData, pushProfileToFamily]
  );

  const handleRegenerateCode = useCallback(async () => {
    if (!family) return;
    try {
      const code = await regenerateJoinCode(family.family.id);
      setJoinCode(code);
      toast.success("Kode undangan baru sudah dibuat.");
    } catch (e) {
      console.error(e);
      toast.error(errMsg(e));
    }
  }, [family]);

  const handleLeaveFamily = useCallback(async () => {
    try {
      const stillExists = await leaveFamily();
      await loadData();
      setJoinCode(null);
      if (stillExists) {
        toast.success("Kamu keluar dari keluarga.");
      } else {
        toast.success("Keluarga dihapus beserta seluruh datanya.");
      }
    } catch (e) {
      console.error(e);
      toast.error(errMsg(e));
    }
  }, [loadData]);

  const handleRemoveFamilyMember = useCallback(
    async (targetUserId: string) => {
      try {
        await removeFamilyMember(targetUserId);
        await loadData();
        toast.success("Anggota dihapus dari keluarga.");
      } catch (e) {
        console.error(e);
        toast.error(errMsg(e));
      }
    },
    [loadData]
  );

  function handleModeChange(m: Mode) {
    setMode(m);
    localStorage.setItem("bqfinance_mode", m);
  }

  async function handleSignOut() {
    try {
      await supabase.auth.signOut();
    } catch {
      toast.error("Gagal keluar. Periksa koneksi lalu coba lagi.");
    }
  }

  async function handleInstallApp() {
    if (!installEvent) return;
    try {
      installEvent.prompt();
      await installEvent.userChoice;
    } catch {
      toast.error("Gagal menginstal aplikasi. Coba lagi.");
    } finally {
      setInstallEvent(null);
    }
  }

  function handleAvatarFile(file: File) {
    if (!file || !file.type.startsWith("image/")) {
      toast.error("Pilih file gambar untuk foto profil.");
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => toast.error("Gagal memuat foto. Coba gunakan gambar lain.");
    reader.onload = () => setCropSrc(reader.result as string);
    reader.readAsDataURL(file);
  }

  async function handleCropConfirm(dataUrl: string) {
    const k = profileKeys(userId);
    const prevAvatar = avatar;
    // Tampilkan dulu supaya UI responsif, lalu unggah ke Storage. Selama proses
    // berjalan, hydrateOwnProfile dilarang menyentuh avatar (avatarBusyRef) supaya
    // poll 5 detik / realtime tidak menampilkan foto lama lagi di tengah jalan.
    avatarBusyRef.current += 1;
    avatarWriteAtRef.current = Date.now();
    updateOwnAvatar(dataUrl);
    syncFamilyAvatar(dataUrl);
    setCropSrc(null);

    try {
      let url: string;
      try {
        url = await uploadProfileAvatar(userId, dataUrl);
      } catch {
        toast.error("Foto gagal diunggah. Cek koneksi lalu coba lagi.");
        updateOwnAvatar(prevAvatar);
        syncFamilyAvatar(prevAvatar);
        return;
      }

      updateOwnAvatar(url);
      syncFamilyAvatar(url);
      cacheLocal(k.avatar, url);
      // Tandai sebagai "belum sampai ke server" SEBELUM menulis, supaya hydrate
      // berikutnya tidak menimpa foto baru ini dengan foto server yang lama.
      cacheLocal(k.pendingAvatar, JSON.stringify(url));
      autoPushedRef.current.avatarUrl = url;

      try {
        await updateMyFamilyAvatar(url);
        clearLocal(k.pendingAvatar);
      } catch {
        toast.error("Foto tersimpan, tapi belum tersinkron ke keluarga. Tarik-turun layar untuk mencoba lagi.");
      }
    } finally {
      // Timestamp ditulis ulang SEBELUM busy dilepas supaya fetch yang dimulai
      // selama upload dianggap basi dan tidak mengembalikan foto lama.
      avatarWriteAtRef.current = Date.now();
      avatarBusyRef.current -= 1;
    }
  }

  async function handleRemoveAvatar() {
    const k = profileKeys(userId);
    avatarBusyRef.current += 1;
    avatarWriteAtRef.current = Date.now();
    updateOwnAvatar(null);
    syncFamilyAvatar(null);
    clearLocal(k.avatar);
    cacheLocal(k.pendingAvatar, JSON.stringify(null));
    autoPushedRef.current.avatarUrl = null;
    // Kosongkan kolom dulu, baru hapus objek. Bila urutannya terbalik dan penulisan
    // gagal, anggota lain akan melihat tautan foto yang sudah mati.
    try {
      try {
        await updateMyFamilyAvatar(null);
        clearLocal(k.pendingAvatar);
      } catch {
        toast.error("Foto gagal dihapus di server. Tarik-turun layar untuk mencoba lagi.");
      }
      try {
        await deleteProfileAvatar(userId);
      } catch {
        // Objek sisa tidak masalah; kolomnya sudah kosong.
      }
    } finally {
      avatarWriteAtRef.current = Date.now();
      avatarBusyRef.current -= 1;
    }
  }

  function dismissOnboarding() {
    localStorage.setItem("bqfinance_onboarded_" + userId, "1");
    setShowOnboarding(false);
  }

  function handleNameChange(next: string) {
    const clean = (next || "").trim();
    const final = clean || nameFromEmail(userEmail);
    const k = profileKeys(userId);
    setDisplayName(final);
    cacheLocal(k.name, final);
    // Tandai sebagai "belum sampai ke server", supaya hydrate tidak menimpa
    // input pengguna dengan nama server yang lama bila penulisan gagal.
    cacheLocal(k.pendingName, JSON.stringify(final));
    autoPushedRef.current.name = final;
    syncMyFamilyName(final);
    // Tidak digate !family lagi: kalau family belum termuat, hydrateOwnProfile
    // akan mengirim ulang nilai ini saat data keluarga tersedia.
    updateMyFamilyName(final)
      .then(() => clearLocal(k.pendingName))
      .catch(() => {
        toast.error("Nama belum tersimpan di server. Tarik-turun layar untuk mencoba lagi.");
      });
  }

  function syncMyFamilyName(name: string) {
    setFamily((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        members: prev.members.map((fm) => (fm.userId === userId ? { ...fm, displayName: name } : fm)),
      };
    });
  }

  return (
    <div
      className="bqfinance-page min-h-screen w-full flex items-center justify-center"
      style={{ background: "var(--bg-page)" }}
    >
      <style>{`
        .bqfinance-blob { position: absolute; border-radius: 999px; filter: blur(30px); opacity: 0.35; pointer-events: none; }
        .bqfinance-blob-a { width: 160px; height: 160px; background: var(--blue); top: -60px; right: -40px; animation: bqfinance-float-a 9s ease-in-out infinite; }
        .bqfinance-blob-b { width: 130px; height: 130px; background: var(--cat-teal); bottom: -50px; left: -30px; animation: bqfinance-float-b 11s ease-in-out infinite; }
        @keyframes bqfinance-float-a { 0%,100% { transform: translate(0,0) scale(1); } 50% { transform: translate(-14px,16px) scale(1.12); } }
        @keyframes bqfinance-float-b { 0%,100% { transform: translate(0,0) scale(1); } 50% { transform: translate(12px,-10px) scale(1.08); } }
        .bqfinance-fade-in { animation: bqfinance-fadein 0.2s ease-out; }
        @keyframes bqfinance-fadein { from { opacity: 0; } to { opacity: 1; } }
        .bqfinance-sheet-up { animation: bqfinance-sheetup 0.28s cubic-bezier(0.22,1,0.36,1); }
        @keyframes bqfinance-sheetup { from { transform: translateY(100%); } to { transform: translateY(0); } }
        .bqfinance-tabfade { animation: bqfinance-tabfade 0.25s ease-out; }
        @keyframes bqfinance-tabfade { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: translateY(0); } }
        .bqfinance-swalter { animation: bqfinance-swalter 0.3s cubic-bezier(0.22,1,0.36,1); }
        @keyframes bqfinance-swalter { from { opacity: 0; transform: translateY(4px) scale(0.97); filter: blur(3px); } to { opacity: 1; transform: translateY(0) scale(1); filter: blur(0); } }
        @media (prefers-reduced-motion: reduce) {
          .bqfinance-blob, .bqfinance-fade-in, .bqfinance-sheet-up, .bqfinance-tabfade, .bqfinance-swalter { animation: none !important; }
        }
      `}</style>

      <div
        className="bqfinance-shell relative w-full flex flex-col overflow-hidden"
        style={{ background: "var(--bg-app)" }}
      >
        <div
          className="px-4 pt-3 pb-2 flex-shrink-0"
          style={{ paddingTop: "calc(0.75rem + env(safe-area-inset-top))" }}
        >
          <div className="flex items-center justify-between mb-3">
            <div>
              <p
                style={{
                  fontFamily: "'Sora', sans-serif",
                  color: "var(--text-primary)",
                  fontWeight: 800,
                  fontSize: 19,
                  letterSpacing: "-0.01em",
                }}
              >
                BQ <span style={{ color: "var(--blue)" }}>Finance</span>
              </p>
              <p style={{ color: "var(--text-muted)", fontSize: 10.5, marginTop: -2 }}>Catat uangmu tanpa ribet</p>
            </div>
            <div className="flex items-center gap-1 flex-shrink-0">
              {installEvent && !isStandalone && (
                <button
                  onClick={handleInstallApp}
                  aria-label="Install aplikasi"
                  title="Install aplikasi"
                  className="transition-transform active:scale-90 flex items-center justify-center rounded-full"
                  style={{ width: 36, height: 36, border: "none", background: "var(--bg-surface)", cursor: "pointer" }}
                >
                  <Download size={16} color="var(--blue)" />
                </button>
              )}
              <button
                onClick={() => setProfileOpen(true)}
                aria-label="Buka profil"
                className="transition-transform active:scale-90 flex items-center gap-2"
                style={{ border: "none", background: "none", padding: 0, cursor: "pointer" }}
              >
                <span
                  className="truncate text-right"
                  style={{ maxWidth: 100, color: "var(--text-primary)", fontSize: 13, fontWeight: 600 }}
                >
                  {displayName}
                </span>
                <ProfileAvatar avatar={avatar} size={38} innerId="sb-header" />
              </button>
            </div>
          </div>
          <div className="flex rounded-xl p-1" style={{ background: "var(--bg-surface)" }}>
            <button
              onClick={() => handleModeChange("pribadi")}
              className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg transition-colors"
              style={{ background: mode === "pribadi" ? "var(--bg-selected)" : "transparent" }}
            >
              <Home size={12} color={mode === "pribadi" ? "var(--blue)" : "var(--text-muted)"} />
              <span
                style={{
                  color: mode === "pribadi" ? "var(--text-primary)" : "var(--text-muted)",
                  fontSize: 11.5,
                  fontWeight: 600,
                }}
              >
                Pribadi
              </span>
            </button>
            <button
              onClick={() => handleModeChange("keluarga")}
              className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg transition-colors"
              style={{ background: mode === "keluarga" ? "var(--bg-selected)" : "transparent" }}
            >
              <Users size={12} color={mode === "keluarga" ? "var(--cat-teal)" : "var(--text-muted)"} />
              <span
                style={{
                  color: mode === "keluarga" ? "var(--text-primary)" : "var(--text-muted)",
                  fontSize: 11.5,
                  fontWeight: 600,
                }}
              >
                Keluarga
              </span>
            </button>
          </div>
          {!isOnline && (
            <div
              className="flex items-center justify-center gap-1.5 mt-2 px-3 py-1.5 rounded-lg"
              style={{ background: "rgba(238,74,73,0.12)" }}
            >
              <WifiOff size={12} color="var(--negative)" />
              <span style={{ color: "var(--negative)", fontSize: 10.5, fontWeight: 600 }}>
                Offline — data yang tampil mungkin belum yang terbaru
              </span>
            </div>
          )}
        </div>

        <div
          ref={scrollRef}
          className="flex-1 overflow-y-auto"
          onTouchStart={onPullStart}
          onTouchMove={onPullMove}
          onTouchEnd={onPullEnd}
        >
          <div
            className={refreshing || pullActive ? "flex items-center justify-center py-0" : "hidden"}
            style={{
              height: refreshing || pullActive ? pullHeight : 0,
              overflow: "hidden",
              transition: "height 0.25s ease",
            }}
          >
            {refreshing ? (
              <Loader2 size={18} className="bqfinance-toast-spin" color="var(--blue)" />
            ) : pullDistance > 52 ? (
              <span style={{ color: "var(--blue)", fontSize: 11, fontWeight: 600 }}>Lepaskan untuk muat ulang</span>
            ) : (
              <span style={{ color: "var(--text-muted)", fontSize: 11 }}>Tarik untuk muat ulang</span>
            )}
          </div>
          {loading ? (
            <LoadingSkeleton />
          ) : loadError ? (
            <div className="flex items-center justify-center h-full px-6 text-center">
              <span style={{ color: "var(--negative)", fontSize: 12 }}>{loadError}</span>
            </div>
          ) : (
            <div key={activeTab} className="bqfinance-tabfade">
              {activeTab === "beranda" && (
                <TabBeranda
                  mode={mode}
                  modeTx={modeTx}
                  modeBudgets={modeBudgets}
                  members={members}
                  setActiveTab={setActiveTab}
                  openQuickAdd={openQuickAdd}
                  categories={displayCategories}
                  hasFamily={!!family}
                />
              )}
              {activeTab === "transaksi" && (
                <TabTransaksi
                  modeTx={modeTx}
                  members={members}
                  mode={mode}
                  displayName={displayName}
                  family={family}
                  onDelete={handleDeleteTransaction}
                  onEdit={openQuickEdit}
                  onDetail={openTxDetail}
                  categories={displayCategories}
                  setActiveTab={setActiveTab}
                />
              )}
              {activeTab === "grafik" && <TabGrafik modeTx={modeTx} />}
              {activeTab === "pengaturan" && (
                <TabPengaturan
                  mode={mode}
                  members={members}
                  modeTx={modeTx}
                  modeBudgets={modeBudgets}
                  onAddMember={handleAddMember}
                  onDeleteMember={handleDeleteMember}
                  onSaveBudget={handleSaveBudget}
                  onDeleteBudget={handleDeleteBudget}
                  onClearData={handleClearData}
                  userEmail={userEmail}
                  userId={userId}
                  onSignOut={handleSignOut}
                  theme={theme}
                  onToggleTheme={() => setTheme((current) => (current === "light" ? "dark" : "light"))}
                  displayName={displayName}
                  avatar={avatar}
                  onNameChange={handleNameChange}
                  categories={displayCategories}
                  family={family}
                  joinCode={joinCode}
                  onCreateFamily={handleCreateFamily}
                  onJoinFamily={handleJoinFamily}
                  onRegenerateCode={handleRegenerateCode}
                  onLeaveFamily={handleLeaveFamily}
                  onRemoveMember={handleRemoveFamilyMember}
                  onRefreshFamily={refreshFamily}
                  onLinkMember={handleLinkMember}
                  onUnlinkMember={handleUnlinkMember}
                />
              )}
            </div>
          )}
        </div>

        <div
          className="relative flex-shrink-0 flex items-center pt-2"
          style={{
            background: "var(--bg-app)",
            borderTop: "1px solid var(--bg-muted)",
            paddingBottom: "env(safe-area-inset-bottom, 6px)",
          }}
        >
          {[
            { id: "beranda", label: "Beranda", icon: Home },
            { id: "transaksi", label: "Transaksi", icon: ListChecks },
            { id: "grafik", label: "Grafik", icon: PieIcon },
            { id: "pengaturan", label: "Pengaturan", icon: Settings },
          ].map((t) => {
            const item = t as { id: TabId; label: string; icon: LucideIcon };
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setActiveTab(item.id)}
                className="flex-1 flex flex-col items-center gap-0.5 py-2"
              >
                <Icon size={18} color={active ? "var(--blue)" : "var(--text-faint)"} strokeWidth={active ? 2.4 : 2} />
                <span style={{ color: active ? "var(--blue)" : "var(--text-faint)", fontSize: 9.5, fontWeight: 600 }}>
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>

        {(activeTab === "beranda" || activeTab === "transaksi") && !(mode === "keluarga" && !family) && (
          <button
            onClick={openQuickAdd}
            className="absolute flex items-center justify-center transition-transform active:scale-90"
            style={{
              width: 52,
              height: 52,
              borderRadius: 999,
              right: 18,
              bottom: "calc(env(safe-area-inset-bottom, 6px) + 72px)",
              background: "linear-gradient(135deg,var(--blue-light),var(--blue))",
              boxShadow: "0 8px 22px rgba(0,171,107,0.4)",
            }}
          >
            <Plus size={22} color="var(--bg-app)" strokeWidth={2.6} />
          </button>
        )}

        {showOnboarding && <OnboardingSheet onClose={dismissOnboarding} />}
        {quickAddOpen && (
          <QuickAddSheet
            mode={mode}
            members={members}
            categories={displayCategories}
            editingTx={editingTx}
            onClose={() => {
              setQuickAddOpen(false);
              setEditingTx(null);
            }}
            onSave={handleSaveTransaction}
            saving={saving}
            onAddCategory={handleAddCategory}
            onUpdateCategory={handleUpdateCategory}
            onDeleteCategory={handleDeleteCategory}
            onReorderCategories={handleReorderCategories}
          />
        )}
        {detailTx && (
          <TxDetailSheet
            tx={detailTx}
            members={members}
            family={family}
            categories={displayCategories}
            onClose={() => setDetailTx(null)}
            onEdit={handleEditFromDetail}
            onDelete={handleDeleteFromDetail}
          />
        )}
        {profileOpen && (
          <ProfileSheet
            onClose={() => setProfileOpen(false)}
            email={userEmail}
            avatar={avatar}
            name={displayName}
            onFileSelect={handleAvatarFile}
            onRemoveAvatar={handleRemoveAvatar}
          />
        )}
        {cropSrc && <CropSheet src={cropSrc} onClose={() => setCropSrc(null)} onConfirm={handleCropConfirm} />}
      </div>
    </div>
  );
}
