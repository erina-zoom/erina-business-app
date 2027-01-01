
/* ========================================
   ERINA BUSINESS APP
   メインアプリケーション
======================================== */

/* ========================================
   1. 基本設定
======================================== */

const APP_CONFIG = {
  defaultTheme: "simple",
  defaultFont: "normal",
  defaultClosingDay: 21
};

const SETTINGS_KEY = "erinaSettings";
const CUSTOMER_STORAGE_KEY = "erinaDemoCustomers";
const MONTHLY_SETTINGS_KEY = "erinaMonthlySettings";
const CLOSING_DAY_KEY = "erinaClosingDay";
const ORDER_STORAGE_KEY = "erinaDemoOrders";
const PRODUCT_CONDITIONS_STORAGE_KEY = "erinaProductConditions";
const LEGACY_MIGRATION_OWNER_KEY = "erinaCloudMigrationOwner";

let activeUserId = null;
let memberProfile = null;
let memberManagerProfile = null;
let rmGroupMembers = [];
let rmGroupRefreshPromise = null;
let referralTreeOrdersByMonth = new Map();
const referralTreeMonthsLoading = new Set();
let cloudDataReady = false;
let cloudSyncQueue = Promise.resolve();
let cloudLoadPromise = null;
let authLoadVersion = 0;
let isHydratingCloudData = false;
let isOfflineUserSession = false;
let productConditions = {};

function storageKeyForUser(key, userId = activeUserId) {
  return userId ? key + "::user:" + userId : key + "::guest";
}

function parseStorageValue(storageKey, fallback) {
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw === null) return fallback;
    const value = JSON.parse(raw);
    return value ?? fallback;
  } catch (error) {
    console.warn("ローカルデータを読み込めませんでした:", storageKey, error);
    return fallback;
  }
}

function readStorage(key, fallback) {
  return parseStorageValue(storageKeyForUser(key), fallback);
}

function readLegacyStorage(key, fallback) {
  return parseStorageValue(key, fallback);
}

function writeUserCache(userId, key, value) {
  localStorage.setItem(storageKeyForUser(key, userId), JSON.stringify(value));
}

function setCloudSyncStatus(message, isError = false) {
  const status = document.getElementById("cloud-sync-status");
  if (!status) return;
  status.textContent = message;
  status.dataset.status = isError ? "error" : "ok";
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(storageKeyForUser(key), JSON.stringify(value));
  } catch (error) {
    console.error("ローカル保存に失敗しました:", error);
    setCloudSyncStatus("端末内への保存に失敗しました。空き容量を確認してください。", true);
    return;
  }

  if (isHydratingCloudData) return;

  if (activeUserId && isOfflineUserSession) {
    markOfflineStorageDirty(activeUserId, key);
    setCloudSyncStatus("⚠️ オフライン中：変更を端末に保存しました。通信が戻ると自動同期します。", true);
    return;
  }

  if (!activeUserId || !cloudDataReady) return;

  const userId = activeUserId;
  const snapshot = JSON.parse(JSON.stringify(value));

  cloudSyncQueue = cloudSyncQueue
    .catch(() => {})
    .then(async () => {
      if (activeUserId !== userId) return;
      if (!cloudDataReady) {
        if (isOfflineUserSession) markOfflineStorageDirty(userId, key);
        return;
      }

      const supabase = window.supabaseClient;
      if (!supabase) throw new Error("Supabaseに接続できません。");

      setCloudSyncStatus("クラウドに保存しています…");

      if (key === CUSTOMER_STORAGE_KEY) {
        await syncCustomersToCloud(supabase, userId, snapshot);
      } else if (key === ORDER_STORAGE_KEY) {
        await syncOrdersToCloud(supabase, userId, snapshot);
      } else if (key === MONTHLY_SETTINGS_KEY) {
        await syncMonthlySettingsToCloud(supabase, userId, snapshot);
      } else if (key === SETTINGS_KEY || key === CLOSING_DAY_KEY || key === PRODUCT_CONDITIONS_STORAGE_KEY) {
        await syncPreferencesToCloud(supabase, userId);
      }

      updateOfflineBaselineForKey(userId, key, snapshot);

      if (activeUserId === userId) {
        setCloudSyncStatus("✅ クラウドに保存しました。");
      }
    })
    .catch(error => {
      console.error("クラウド保存に失敗しました:", error);
      if (activeUserId === userId) {
        markOfflineStorageDirty(userId, key);
        setCloudSyncStatus("⚠️ クラウド保存に失敗しました。通信が戻ると再同期します。", true);
      }
    });
}

function createRecordId() {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return window.crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, char => {
    const random = Math.random() * 16 | 0;
    const value = char === "x" ? random : (random & 3 | 8);
    return value.toString(16);
  });
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ""));
}

function throwIfSupabaseError(result) {
  if (result && result.error) throw result.error;
  return result ? result.data : null;
}


const MEMBER_PROFILE_CACHE_PREFIX = "erinaMemberProfile::user:";
function memberProfileCacheKey(userId = activeUserId) { return MEMBER_PROFILE_CACHE_PREFIX + String(userId || ""); }
function isMemberProfileComplete(profile = memberProfile) {
  return Boolean(profile && String(profile.display_name || "").trim() && String(profile.rank || "").trim() && String(profile.member_number || "").trim());
}
function cacheMemberProfile(profile, userId = activeUserId) {
  if (!userId) return;
  try {
    if (profile) localStorage.setItem(memberProfileCacheKey(userId), JSON.stringify(profile));
    else localStorage.removeItem(memberProfileCacheKey(userId));
  } catch (error) { console.warn("会員プロフィールを端末に保存できませんでした。", error); }
}
function readCachedMemberProfile(userId = activeUserId) {
  if (!userId) return null;
  try {
    const value = localStorage.getItem(memberProfileCacheKey(userId));
    return value ? JSON.parse(value) : null;
  } catch (error) { console.warn("会員プロフィールの端末キャッシュを読み込めませんでした。", error); return null; }
}
function normalizeRpcObject(value) {
  if (Array.isArray(value)) return value[0] || null;
  return value && typeof value === "object" ? value : null;
}
function ensureSelfCustomerFromProfile(profile = memberProfile) {
  if (!activeUserId || !isMemberProfileComplete(profile)) return false;
  const fields = {
    name: String(profile.display_name || "").trim(),
    memberNumber: String(profile.member_number || "").trim(),
    rank: String(profile.rank || "").trim()
  };
  const existing = customers.find(customer => String(customer.id) === String(activeUserId));
  if (existing) Object.assign(existing, fields, {isSelf:true});
  else customers.unshift({id:activeUserId,...fields,phone:"",address:"",isSelf:true,createdAt:new Date().toISOString()});
  saveCustomers();
  renderCustomers();
  renderOrderCustomerOptions();
  return true;
}
function renderAccountMemberProfile() {
  const panel=document.getElementById("member-profile-panel");
  const code=document.getElementById("member-code-display");
  const name=document.getElementById("member-profile-name");
  const rank=document.getElementById("member-profile-rank");
  const number=document.getElementById("member-profile-number");
  const join=document.getElementById("rm-join-panel");
  const dashboard=document.getElementById("rm-group-panel");
  const manager=document.getElementById("member-rm-status");
  const status=document.getElementById("member-profile-status");
  if(panel) panel.hidden=!activeUserId;
  if(code) code.textContent=memberProfile?.member_code||"準備中";
  if(name) name.value=memberProfile?.display_name||"";
  if(rank) rank.value=memberProfile?.rank||"";
  if(number) number.value=memberProfile?.member_number||"";
  if(status) status.textContent=memberProfile
    ? (isMemberProfileComplete()?"登録済みです。紹介コード・会員情報はいつでも確認できます。":"氏名・ランク・会員番号を入力して登録してください。")
    : (activeUserId?"5桁コードの準備ができていません。Supabase設定を確認してください。":"ログイン後に登録できます。");
  if(join) {
    join.hidden=!activeUserId||!isMemberProfileComplete();
    const title=document.getElementById("rm-join-heading");
    const description=document.getElementById("rm-join-description");
    const label=document.getElementById("rm-join-code-label");
    const button=document.getElementById("join-rm-group-button");
    if(title) title.textContent=memberProfile?.manager_user_id?"紹介者を確認・変更":"紹介者コードを登録";
    if(description) description.textContent=memberProfile?.manager_user_id
      ?"紹介者の5桁コードを入力すると紹介者を変更できます。あなたの直下メンバーと、その先の紹介ツリーはそのまま引き継がれます。"
      :"あなたを紹介した人から5桁コードを教えてもらい、入力してください。入力した人があなたの直属の紹介者になります。";
    if(label) label.textContent="紹介者の5桁コード";
    if(button) button.textContent=memberProfile?.manager_user_id?"紹介者を変更する":"紹介者に登録する";
  }
  if(dashboard) dashboard.hidden=!activeUserId||!isMemberProfileComplete();
  const groupNav=document.querySelector('[data-page="group"]');
  if(groupNav) groupNav.hidden=false;
  const dashboardTitle=document.getElementById("rm-group-heading");
  const dashboardDescription=document.getElementById("rm-group-description");
  if(dashboardTitle) dashboardTitle.textContent="紹介ツリー実績";
  if(dashboardDescription) dashboardDescription.textContent="自分の購入実績と、あなたが直接・間接に紹介した全メンバーの個数・ポイントを確認できます。下位メンバーの実績はあなたの合計にも加算されます。";
  if(manager) {
    manager.hidden=!memberProfile?.manager_user_id;
    const parentRank=memberManagerProfile?.rank||"会員";
    manager.textContent=memberProfile?.manager_user_id
      ? (memberManagerProfile?.display_name
        ?"紹介者："+memberManagerProfile.display_name+"（"+parentRank+"）"
        :"紹介者に登録されています。")
      :"";
  }
  const leave=document.getElementById("leave-rm-group-button");
  if(leave) leave.hidden=!memberProfile?.manager_user_id;
  const month=document.getElementById("rm-group-month");
  if(month&&!month.value) month.value=getTodayMonth();
}


function canViewRMGroups() {
  // ランクに関係なく、自分の紹介コードから始まる直下・間接メンバーを表示する。
  return isMemberProfileComplete(memberProfile);
}
async function refreshGroupPage() {
  const panel=document.getElementById("group-page-content");
  const status=document.getElementById("group-page-status");
  const monthInput=document.getElementById("group-page-month");
  if(!panel) return;
  if(!activeUserId) {
    panel.replaceChildren();
    if(status) status.textContent="ログインすると、紹介ツリーの目標・実績を確認できます。";
    return;
  }
  if(!canViewRMGroups()) {
    panel.replaceChildren();
    if(status) status.textContent="会員情報（氏名・ランク・会員番号）を登録してください。";
    return;
  }
  if(!navigator.onLine||!cloudDataReady) {
    if(status) status.textContent="オンライン時にグループ実績を読み込めます。";
    return;
  }
  const monthKey=/^\\d{4}-\\d{2}$/.test(monthInput?.value||"")?monthInput.value:getTodayMonth();
  if(monthInput) monthInput.value=monthKey;
  const range=getMonthDateRange(monthKey,getClosingDay());
  if(status) status.textContent="紹介ツリーの目標・実績を読み込んでいます…";
  const result=await window.supabaseClient.rpc("get_rm_group_dashboard",{
    p_start_date:dateToLocalKey(range.start),
    p_end_date:dateToLocalKey(range.end),
    p_month_key:monthKey
  });
  const rows=throwIfSupabaseError(result)||[];
  panel.replaceChildren();
  if(rows[0]?.visibility_mode==="goal_only") {
    const row=rows[0];
    const card=document.createElement("section");
    card.className="rm-dashboard-group rm-dashboard-summary";
    const heading=document.createElement("h3");
    heading.textContent=(row.rm_name||"紹介者")+"が設定した今月の目標";
    const goal=document.createElement("p");
    goal.textContent="目標："+Number(row.goal_count||0).toLocaleString("ja-JP")+"個 / "+Number(row.goal_points||0).toFixed(2)+"pt";
    const remaining=document.createElement("p");
    remaining.className="rm-dashboard-goal";
    remaining.textContent="目標達成まであと："+Number(row.remaining_count||0).toLocaleString("ja-JP")+"個 / "+Number(row.remaining_points||0).toFixed(2)+"pt";
    card.append(heading,goal,remaining);
    panel.appendChild(card);
    if(status) status.textContent="✅ "+(row.rm_name||"紹介者")+"の設定目標を表示しています。個人別の実績詳細は表示されません。 "+formatMonthLabel(monthKey);
    return;
  }
  const groups=new Map();
  rows.forEach(row=>{
    const key=String(row.rm_user_id);
    if(!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(row);
  });
  let totalCount=0,totalPoints=0,totalMembers=0;
  groups.forEach(members=>{
    const group=document.createElement("section");
    group.className="rm-dashboard-group";
    const heading=document.createElement("h3");
    heading.textContent="紹介ツリー";
    group.appendChild(heading);
    let groupCount=0,groupPoints=0;
    members.sort((a,b)=>Number(a.depth)-Number(b.depth));
    members.forEach(member=>{
      const depth=Number(member.depth);
      const isUpline=depth<0 || member.visibility_mode==="upline";
      const count=Number(member.item_count||0);
      const points=Number(member.points||0);
      if(!isUpline){groupCount+=count;groupPoints+=points;totalMembers++;}
      const line=document.createElement("div");
      line.className="rm-dashboard-member"+(depth===0?" rm-dashboard-root":"")+(isUpline?" rm-dashboard-upline":"");
      const name=document.createElement("strong");
      const prefix=isUpline?"⓪ ":depth===0?"∟ ":"　".repeat(Math.min(Math.max(depth-1,0),5))+"∟ ";
      name.textContent=prefix+(member.display_name||"氏名未登録")+"（"+(member.member_rank||"ランク未登録")+"）";
      line.appendChild(name);
      if(!isUpline){
        const stats=document.createElement("span");
        stats.textContent=count.toLocaleString("ja-JP")+"個 / "+points.toFixed(2)+"pt";
        line.appendChild(stats);
      }
      group.appendChild(line);
      if(!isUpline && member.visibility_mode==="details") {
        const detailButton=document.createElement("button");
        detailButton.type="button";
        detailButton.className="secondary-button rm-member-detail-toggle";
        detailButton.textContent="詳細を見る";
        const detailPanel=document.createElement("div");
        detailPanel.className="rm-member-order-details";
        detailPanel.hidden=true;
        detailButton.addEventListener("click",()=>{
          detailPanel.hidden=!detailPanel.hidden;
          detailButton.textContent=detailPanel.hidden?"詳細を見る":"詳細を閉じる";
        });
        const orders=Array.isArray(member.order_details)?member.order_details:[];
        if(!orders.length) {
          const empty=document.createElement("p");
          empty.textContent="この月の注文はありません。";
          detailPanel.appendChild(empty);
        }
        orders.forEach(order=>{
          const orderCard=document.createElement("article");
          orderCard.className="rm-member-order-card";
          const orderHeading=document.createElement("h4");
          orderHeading.textContent=(order.order_date||"日付未設定")+"｜"+(order.customer_name||"一般購入")+"｜"+(order.rank||"ランク未設定");
          orderCard.appendChild(orderHeading);
          (Array.isArray(order.items)?order.items:[]).forEach(item=>{
            const itemLine=document.createElement("p");
            const quantity=Number(item.quantity||0);
            const unitPrice=Number(item.unitPrice||0);
            const subtotal=Number(item.subtotal??unitPrice*quantity);
            itemLine.textContent=(item.name||"商品")+"："+quantity+"個 × "+unitPrice.toLocaleString("ja-JP")+"円 = "+subtotal.toLocaleString("ja-JP")+"円";
            orderCard.appendChild(itemLine);
          });
          const totals=document.createElement("p");
          totals.className="rm-dashboard-goal";
          totals.textContent="注文合計："+Number(order.total_price||0).toLocaleString("ja-JP")+"円 / "+Number(order.count||0)+"個 / "+Number(order.points||0).toFixed(2)+"pt";
          orderCard.appendChild(totals);
          detailPanel.appendChild(orderCard);
        });
        group.append(detailButton,detailPanel);
      }
    });
    totalCount+=groupCount;totalPoints+=groupPoints;
    const subtotal=document.createElement("p");
    subtotal.className="rm-dashboard-goal";
    subtotal.textContent="グループ合計："+groupCount.toLocaleString("ja-JP")+"個 / "+groupPoints.toFixed(2)+"pt";
    group.append(subtotal);
    panel.appendChild(group);
  });
  if(!groups.size) {
    const empty=document.createElement("p");
    empty.className="rm-group-empty";
    empty.textContent="まだ紹介メンバーがいません。自分の5桁コードを共有して、紹介したい人に登録してもらってください。";
    panel.appendChild(empty);
  }
  const summary=document.createElement("section");
  summary.className="rm-dashboard-group rm-dashboard-summary";
  const summaryTitle=document.createElement("h3");
  summaryTitle.textContent="表示中の紹介ツリー合計";
  const summaryValue=document.createElement("p");
  summaryValue.textContent=totalCount.toLocaleString("ja-JP")+"個 / "+totalPoints.toFixed(2)+"pt";
  summary.append(summaryTitle,summaryValue);
  panel.prepend(summary);
  if(status) status.textContent="✅ "+groups.size+"グループ・"+totalMembers+"人の個別実績を表示しています。 "+formatMonthLabel(monthKey)+"（"+formatDate(range.start)+" ～ "+formatDate(range.end)+"）";
}

function dateToLocalKey(date) {
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,"0"),String(date.getDate()).padStart(2,"0")].join("-");
}
async function loadMemberProfile(supabase=window.supabaseClient) {
  if(!supabase||!activeUserId) return null;
  const result=await supabase.rpc("get_my_member_profile");
  const profile=normalizeRpcObject(throwIfSupabaseError(result));
  if(!profile) throw new Error("会員プロフィールが見つかりません。");
  memberProfile=profile; cacheMemberProfile(profile); memberManagerProfile=null;
  if(profile.manager_user_id) {
    const managerResult=await supabase.rpc("get_my_rm_manager");
    memberManagerProfile=normalizeRpcObject(throwIfSupabaseError(managerResult));
  }
  ensureSelfCustomerFromProfile(profile); renderAccountMemberProfile();
  if(isMemberProfileComplete(profile)) await refreshRMGroupDashboard();
  else {
    rmGroupMembers=[];
    const list=document.getElementById("rm-group-members");
    if(list) list.replaceChildren();
  }
  return profile;
}
function appendRMGroupMemberCard(container,member,totals) {
  const card=document.createElement("article");
  card.className="rm-group-member-card";
  const depth=Math.max(1,Number(member.depth)||1);
  card.dataset.depth=String(depth);
  card.style.marginLeft=Math.min(depth*14,84)+"px";
  if(depth>1) card.classList.add("rm-group-member-descendant");
  const heading=document.createElement("div"); heading.className="rm-group-member-heading";
  const name=document.createElement("strong"); name.textContent="メンバー："+(member.display_name||"氏名未登録");
  heading.append(name);
  const stats=document.createElement("div"); stats.className="rm-group-member-stats";
  [["個数",totals.count+"個"],["ポイント",totals.points.toFixed(2)+"pt"]].forEach(([label,value])=>{
    const item=document.createElement("div");
    const caption=document.createElement("span"); caption.textContent=label;
    const strong=document.createElement("strong"); strong.textContent=value;
    item.append(caption,strong); stats.appendChild(item);
  });
  card.append(heading,stats); container.appendChild(card);
}

async function refreshRMGroupDashboard(requestedMonthKey = "") {
  if(!activeUserId||!isMemberProfileComplete()) return;
  if(!navigator.onLine||!cloudDataReady) {
    const status=document.getElementById("rm-group-status");
    if(status) status.textContent="オンライン時に紹介ツリーの実績を読み込めます。";
    return;
  }
  if(rmGroupRefreshPromise) return rmGroupRefreshPromise;
  rmGroupRefreshPromise=(async()=>{
    const supabase=window.supabaseClient;
    const status=document.getElementById("rm-group-status");
    const container=document.getElementById("rm-group-members");
    if(!supabase||!container) return;
    if(status) status.textContent="紹介ツリーの実績を読み込んでいます…";
    const monthInput=document.getElementById("rm-group-month");
    const requestedMonth=typeof requestedMonthKey==="string"&&/^\d{4}-\d{2}$/.test(requestedMonthKey)?requestedMonthKey:"";
    const monthKey=requestedMonth||(/^\d{4}-\d{2}$/.test(monthInput?.value||"")?monthInput.value:getTodayMonth());
    if(monthInput) monthInput.value=monthKey;
    const range=getMonthDateRange(monthKey,getClosingDay());
    const startKey=dateToLocalKey(range.start),endKey=dateToLocalKey(range.end);
    const memberResult=await supabase.rpc("get_my_rm_group_members");
    const memberRows=throwIfSupabaseError(memberResult)||[];
    rmGroupMembers=Array.isArray(memberRows)?memberRows:[];
    const allMembers=[{
      member_user_id:activeUserId,display_name:memberProfile.display_name,
      member_rank:memberProfile.rank,member_number:memberProfile.member_number,depth:0
    },...rmGroupMembers];

    // RLS restricts this query to this account and every direct/indirect descendant.
    // Pagination avoids a long .in() list if the referral tree becomes large.
    let orders=[],from=0,pageSize=500;
    while(true) {
      const orderResult=await supabase.from("orders")
        .select("user_id,order_date,count,points,total_price,created_at")
        .gte("order_date",startKey).lte("order_date",endKey)
        .order("order_date",{ascending:true}).range(from,from+pageSize-1);
      const rows=throwIfSupabaseError(orderResult)||[];
      orders.push(...rows);
      if(rows.length<pageSize) break;
      from+=pageSize;
    }

    referralTreeOrdersByMonth.set(monthKey,orders.filter(order=>String(order.user_id)!==String(activeUserId)));
    const byUser=new Map();
    allMembers.forEach(item=>byUser.set(item.member_user_id,{count:0,points:0,amount:0,orders:0}));
    orders.forEach(order=>{
      const day=String(order.order_date||order.created_at||"").slice(0,10);
      if(!day||day<startKey||day>endKey)return;
      const totals=byUser.get(order.user_id);
      if(!totals)return;
      // order.count and order.points are stored with promotional products excluded.
      totals.count+=Number(order.count||0);
      totals.points+=Number(order.points||0);
      totals.amount+=Number(order.total_price||0);
      totals.orders+=1;
    });
    const total={count:0,points:0,amount:0,orders:0};
    byUser.forEach(value=>{
      total.count+=value.count;total.points+=value.points;
      total.amount+=value.amount;total.orders+=value.orders;
    });
    const set=(id,value)=>{const el=document.getElementById(id);if(el)el.textContent=value;};
    set("rm-group-total-count",total.count+"個");
    set("rm-group-total-points",total.points.toFixed(2)+"pt");
    set("rm-group-total-amount",total.amount.toLocaleString("ja-JP")+"円");
    set("rm-group-total-orders",total.orders+"回");
    set("rm-group-period",formatMonthLabel(monthKey)+"（"+formatDate(range.start)+" ～ "+formatDate(range.end)+"）");
    container.replaceChildren();
    if(!rmGroupMembers.length) {
      const empty=document.createElement("p");empty.className="rm-group-empty";
      empty.textContent="まだ紹介メンバーがいません。あなたの5桁コードを共有して、紹介したい人に入力してもらってください。";
      container.appendChild(empty);
    }
    allMembers.forEach(member=>appendRMGroupMemberCard(
      container,member,byUser.get(member.member_user_id)||{count:0,points:0,amount:0,orders:0}
    ));
    if(status)status.textContent="✅ 自分を含む紹介ツリー："+(rmGroupMembers.length+1)+"人を表示しています。";
    renderHome();
    renderMonthlyPage();
  })().catch(error=>{
    console.error("紹介ツリー実績の読み込みに失敗しました。",error);
    const status=document.getElementById("rm-group-status");
    const detail=[error?.message,error?.details,error?.hint,error?.code].filter(Boolean).join(" / ");
    if(status)status.textContent="紹介ツリーの実績を読み込めませんでした。"+(detail?" エラー："+detail:" 詳細はブラウザのコンソールを確認してください。");
  }).finally(()=>{rmGroupRefreshPromise=null;});
  return rmGroupRefreshPromise;
}

async function saveMyMemberProfile() {
  if(!activeUserId||!cloudDataReady||isOfflineUserSession){alert("会員情報の登録・変更にはオンラインでログインしてください。");return;}
  const name=document.getElementById("member-profile-name")?.value.trim()||"";
  const rank=document.getElementById("member-profile-rank")?.value||"";
  const number=document.getElementById("member-profile-number")?.value.trim()||"";
  if(!name||!rank||!number){alert("氏名・ランク・会員番号をすべて入力してください。");return;}
  const button=document.getElementById("save-member-profile-button");
  if(button){button.disabled=true;button.textContent="保存しています…";}
  try{
    const result=await window.supabaseClient.rpc("update_my_member_profile",{p_display_name:name,p_rank:rank,p_member_number:number});
    const profile=normalizeRpcObject(throwIfSupabaseError(result));
    if(!profile)throw new Error("会員情報を保存できませんでした。");
    memberProfile=profile;cacheMemberProfile(profile);ensureSelfCustomerFromProfile(profile);
    await loadMemberProfile();
    const status=document.getElementById("member-profile-status");
    if(status)status.textContent="✅ 会員情報を保存しました。自己購入分の顧客情報と注文時の表示も更新しました。";
  }catch(error){
    console.error("会員情報の保存に失敗しました。",error);
    alert("会員情報を保存できませんでした。Supabaseの共有設定を確認してください。\n"+(error.message||""));
  }finally{if(button){button.disabled=false;button.textContent="会員情報を保存";}}
}
async function joinRMGroupByCode() {
  if(!activeUserId||!cloudDataReady||isOfflineUserSession){alert("紹介者の登録・変更にはオンラインでログインしてください。");return;}
  const input=document.getElementById("rm-join-code");
  const code=String(input?.value||"").trim();
  if(!/^\d{5}$/.test(code)){alert("紹介者の5桁コードを入力してください。");return;}
  if(memberProfile?.manager_user_id&&!confirm("紹介者を変更しますか？\nあなたが紹介した直下メンバーと、その先の紹介ツリーはそのまま引き継がれます。"))return;
  const button=document.getElementById("join-rm-group-button");
  if(button){button.disabled=true;button.textContent="登録しています…";}
  try{
    const result=await window.supabaseClient.rpc("join_referral_tree",{p_referral_code:code});
    throwIfSupabaseError(result);
    if(input)input.value="";
    await loadMemberProfile();
    alert("紹介者を登録しました。あなたの紹介ツリーと購入実績が新しい紹介者の傘下に反映されます。");
  }catch(error){
    console.error("紹介者の登録に失敗しました。",error);
    alert("紹介者を登録できませんでした。\n"+(error.message||"5桁コードを確認してください。"));
  }finally{
    if(button){button.disabled=false;button.textContent=memberProfile?.manager_user_id?"紹介者を変更する":"紹介者に登録する";}
  }
}
async function leaveRMGroup() {
  if(!activeUserId||!memberProfile?.manager_user_id)return;
  if(!confirm("現在の紹介者との所属を解除しますか？\nあなたが紹介したメンバーは、引き続きあなたの傘下に残ります。"))return;
  try{
    const result=await window.supabaseClient.rpc("leave_referral_tree");
    throwIfSupabaseError(result);
    await loadMemberProfile();
    alert("紹介者との所属を解除しました。あなたの傘下メンバーはそのまま残っています。");
  }catch(error){
    console.error("紹介者との所属解除に失敗しました。",error);
    alert("所属を解除できませんでした。\n"+(error.message||""));
  }
}

async function syncCustomersToCloud(supabase, userId, rows) {
  const existingResult = await supabase.from("customers").select("id").eq("user_id", userId);
  const existing = throwIfSupabaseError(existingResult) || [];

  const normalized = (Array.isArray(rows) ? rows : []).map(customer => ({
    id: customer.id,
    user_id: userId,
    name: customer.name || "",
    member_number: customer.memberNumber || customer.member_number || "",
    rank: customer.rank || "",
    phone: customer.phone || "",
    address: customer.address || "",
    referrer_customer_id: customer.referrerCustomerId || null,
    referrer_name: customer.referrerName || "",
    referrer_member_number: customer.referrerMemberNumber || "",
    created_at: customer.createdAt || customer.created_at || new Date().toISOString()
  }));

  const keepIds = new Set(normalized.map(customer => customer.id));
  const removedIds = existing.map(row => row.id).filter(id => !keepIds.has(id));

  if (normalized.length) {
    throwIfSupabaseError(await supabase.from("customers").upsert(normalized, { onConflict: "id" }));
  }

  if (removedIds.length) {
    throwIfSupabaseError(await supabase.from("orders")
      .update({ customer_id: null }).eq("user_id", userId).in("customer_id", removedIds));
    throwIfSupabaseError(await supabase.from("customers")
      .delete().eq("user_id", userId).in("id", removedIds));
  }
}

async function syncOrdersToCloud(supabase, userId, rows) {
  const existingResult = await supabase.from("orders").select("id").eq("user_id", userId);
  const existing = throwIfSupabaseError(existingResult) || [];

  const normalized = (Array.isArray(rows) ? rows : []).map(order => ({
    id: order.id,
    user_id: userId,
    customer_id: order.customerId || null,
    customer_name: order.customerName || "",
    customer_member_number: order.customerMemberNumber || "",
    referrer_customer_id: order.referrerCustomerId || null,
    referrer_name: order.referrerName || "",
    referrer_member_number: order.referrerMemberNumber || "",
    order_date: order.date || null,
    rank: order.rank || "",
    items: Array.isArray(order.items) ? order.items : [],
    count: Number(order.count || order.quantity || 0),
    total_price: Number(order.totalPrice || 0),
    points: Number(order.points || 0),
    created_at: order.createdAt || new Date().toISOString()
  }));

  const keepIds = new Set(normalized.map(order => order.id));
  const removedIds = existing.map(row => row.id).filter(id => !keepIds.has(id));

  if (normalized.length) {
    throwIfSupabaseError(await supabase.from("orders").upsert(normalized, { onConflict: "id" }));
  }

  if (removedIds.length) {
    throwIfSupabaseError(await supabase.from("orders")
      .delete().eq("user_id", userId).in("id", removedIds));
  }
}

async function syncMonthlySettingsToCloud(supabase, userId, allSettings) {
  const rows = Object.entries(allSettings || {}).map(([monthKey, settings]) => ({
    user_id: userId,
    month_key: monthKey,
    settings
  }));
  if (!rows.length) return;
  throwIfSupabaseError(await supabase.from("monthly_settings")
    .upsert(rows, { onConflict: "user_id,month_key" }));
}

async function syncPreferencesToCloud(supabase, userId) {
  const preferences = {
    settings: readStorage(SETTINGS_KEY, {}),
    closingDay: getClosingDay(),
    productConditions: readStorage(PRODUCT_CONDITIONS_STORAGE_KEY, {})
  };
  throwIfSupabaseError(await supabase.from("user_preferences")
    .upsert({ user_id: userId, preferences }, { onConflict: "user_id" }));
}

function customerFromCloud(row) {
  return {
    id: row.id,
    name: row.name || "",
    memberNumber: row.member_number || "",
    rank: row.rank || "",
    phone: row.phone || "",
    address: row.address || "",
    referrerCustomerId: row.referrer_customer_id || "",
    referrerName: row.referrer_name || "",
    referrerMemberNumber: row.referrer_member_number || "",
    createdAt: row.created_at || new Date().toISOString()
  };
}

function orderFromCloud(row) {
  return {
    id: row.id,
    date: row.order_date || "",
    customerId: row.customer_id || "",
    customerName: row.customer_name || "一般購入",
    customerMemberNumber: row.customer_member_number || "",
    referrerCustomerId: row.referrer_customer_id || "",
    referrerName: row.referrer_name || "",
    referrerMemberNumber: row.referrer_member_number || "",
    rank: row.rank || "",
    items: Array.isArray(row.items) ? row.items : [],
    count: Number(row.count || 0),
    quantity: Number(row.count || 0),
    totalPrice: Number(row.total_price || 0),
    points: Number(row.points || 0),
    createdAt: row.created_at || new Date().toISOString()
  };
}

async function fetchUserCloudData(supabase, userId) {
  const results = await Promise.all([
    supabase.from("customers").select("*").eq("user_id", userId),
    supabase.from("orders").select("*").eq("user_id", userId),
    supabase.from("monthly_settings").select("*").eq("user_id", userId),
    supabase.from("user_preferences").select("preferences").eq("user_id", userId).maybeSingle()
  ]);

  const customerRows = throwIfSupabaseError(results[0]) || [];
  const orderRows = throwIfSupabaseError(results[1]) || [];
  const monthlyRows = throwIfSupabaseError(results[2]) || [];
  const preferencesRow = throwIfSupabaseError(results[3]);

  const monthlySettings = {};
  monthlyRows.forEach(row => {
    monthlySettings[row.month_key] = row.settings || {};
  });

  return {
    customers: customerRows.map(customerFromCloud),
    orders: orderRows.map(orderFromCloud),
    monthlySettings,
    preferences: preferencesRow?.preferences || {}
  };
}

async function migrateLegacyDataToUser(supabase, userId) {
  const legacyCustomersValue = readLegacyStorage(CUSTOMER_STORAGE_KEY, null);
  const guestCustomersValue = parseStorageValue(storageKeyForUser(CUSTOMER_STORAGE_KEY, null), []);
  const legacyOrdersValue = readLegacyStorage(ORDER_STORAGE_KEY, null);
  const guestOrdersValue = parseStorageValue(storageKeyForUser(ORDER_STORAGE_KEY, null), []);
  const legacyMonthlyValue = readLegacyStorage(MONTHLY_SETTINGS_KEY, null);
  const guestMonthlyValue = parseStorageValue(storageKeyForUser(MONTHLY_SETTINGS_KEY, null), {});
  const legacySettingsValue = readLegacyStorage(SETTINGS_KEY, null);
  const guestSettingsValue = parseStorageValue(storageKeyForUser(SETTINGS_KEY, null), {
    theme: APP_CONFIG.defaultTheme,
    font: APP_CONFIG.defaultFont
  });

  const legacyCustomers = Array.isArray(legacyCustomersValue) && legacyCustomersValue.length
    ? legacyCustomersValue
    : guestCustomersValue;
  const legacyOrders = Array.isArray(legacyOrdersValue) && legacyOrdersValue.length
    ? legacyOrdersValue
    : guestOrdersValue;
  const legacyMonthlySettings = legacyMonthlyValue && Object.keys(legacyMonthlyValue).length
    ? legacyMonthlyValue
    : guestMonthlyValue;
  const legacySettings = legacySettingsValue || guestSettingsValue;
  const legacyClosingDay = Number(
    readLegacyStorage(CLOSING_DAY_KEY, parseStorageValue(storageKeyForUser(CLOSING_DAY_KEY, null), APP_CONFIG.defaultClosingDay))
  );
  const legacyProductConditionsValue = readLegacyStorage(PRODUCT_CONDITIONS_STORAGE_KEY, null);
  const guestProductConditionsValue = parseStorageValue(
    storageKeyForUser(PRODUCT_CONDITIONS_STORAGE_KEY, null),
    {}
  );
  const legacyProductConditions =
    legacyProductConditionsValue && Object.keys(legacyProductConditionsValue).length
      ? legacyProductConditionsValue
      : guestProductConditionsValue;

  const customerIdMap = new Map();
  const migratedCustomers = (Array.isArray(legacyCustomers) ? legacyCustomers : []).map(customer => {
    const newId = isUuid(customer.id) ? customer.id : createRecordId();
    customerIdMap.set(String(customer.id), newId);
    return {
      ...customer,
      id: newId,
      createdAt: customer.createdAt || new Date().toISOString()
    };
  });

  const migratedOrders = (Array.isArray(legacyOrders) ? legacyOrders : []).map(order => ({
    ...order,
    id: isUuid(order.id) ? order.id : createRecordId(),
    customerId: order.customerId ? (customerIdMap.get(String(order.customerId)) || "") : "",
    customerName: order.customerName || "一般購入",
    customerMemberNumber: order.customerMemberNumber || "",
    createdAt: order.createdAt || new Date().toISOString()
  }));

  await syncCustomersToCloud(supabase, userId, migratedCustomers);
  await syncOrdersToCloud(supabase, userId, migratedOrders);
  await syncMonthlySettingsToCloud(supabase, userId, legacyMonthlySettings);

  const preferences = {
    settings: legacySettings || { theme: APP_CONFIG.defaultTheme, font: APP_CONFIG.defaultFont },
    closingDay: Number.isInteger(legacyClosingDay) && legacyClosingDay >= 19 && legacyClosingDay <= 26
      ? legacyClosingDay
      : APP_CONFIG.defaultClosingDay,
    productConditions: legacyProductConditions || {}
  };
  throwIfSupabaseError(await supabase.from("user_preferences")
    .upsert({ user_id: userId, preferences }, { onConflict: "user_id" }));

  return {
    customers: migratedCustomers,
    orders: migratedOrders,
    monthlySettings: legacyMonthlySettings || {},
    preferences
  };
}

function cacheCloudDataForUser(userId, cloudData) {
  writeUserCache(userId, CUSTOMER_STORAGE_KEY, cloudData.customers);
  writeUserCache(userId, ORDER_STORAGE_KEY, cloudData.orders);
  writeUserCache(userId, MONTHLY_SETTINGS_KEY, cloudData.monthlySettings);
  writeUserCache(userId, SETTINGS_KEY, cloudData.preferences.settings || {});
  writeUserCache(userId, CLOSING_DAY_KEY, cloudData.preferences.closingDay || APP_CONFIG.defaultClosingDay);
  writeUserCache(userId, PRODUCT_CONDITIONS_STORAGE_KEY, cloudData.preferences.productConditions || {});
}


const OFFLINE_DIRTY_STORAGE_PREFIX = "erinaOfflineDirtyKeys::user:";
const OFFLINE_BASELINE_STORAGE_PREFIX = "erinaCloudBaseline::user:";

let offlineSyncPromise = null;

function offlineDirtyStorageKey(userId) {
  return OFFLINE_DIRTY_STORAGE_PREFIX + userId;
}

function offlineBaselineStorageKey(userId) {
  return OFFLINE_BASELINE_STORAGE_PREFIX + userId;
}

function stableJson(value) {
  if (value === undefined) return "undefined";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  return "{" + Object.keys(value).sort().map(key =>
    JSON.stringify(key) + ":" + stableJson(value[key])
  ).join(",") + "}";
}

function offlineValuesEqual(left, right) {
  return stableJson(left) === stableJson(right);
}

function getOfflineDirtyKeys(userId) {
  const keys = parseStorageValue(offlineDirtyStorageKey(userId), []);
  return Array.isArray(keys) ? [...new Set(keys)] : [];
}

function saveOfflineDirtyKeys(userId, keys) {
  localStorage.setItem(offlineDirtyStorageKey(userId), JSON.stringify([...new Set(keys)]));
}

function markOfflineStorageDirty(userId, key) {
  if (!userId || !key) return;
  const keys = getOfflineDirtyKeys(userId);
  if (!keys.includes(key)) keys.push(key);
  saveOfflineDirtyKeys(userId, keys);
}

function readUserStorage(userId, key, fallback) {
  return parseStorageValue(storageKeyForUser(key, userId), fallback);
}

function getUserCacheSnapshot(userId) {
  return {
    customers: readUserStorage(userId, CUSTOMER_STORAGE_KEY, []),
    orders: readUserStorage(userId, ORDER_STORAGE_KEY, []),
    monthlySettings: readUserStorage(userId, MONTHLY_SETTINGS_KEY, {}),
    preferences: {
      settings: readUserStorage(userId, SETTINGS_KEY, {}),
      closingDay: readUserStorage(userId, CLOSING_DAY_KEY, APP_CONFIG.defaultClosingDay),
      productConditions: readUserStorage(userId, PRODUCT_CONDITIONS_STORAGE_KEY, {})
    }
  };
}

function saveOfflineBaseline(userId, cloudData) {
  if (!userId || !cloudData) return;
  try {
    localStorage.setItem(offlineBaselineStorageKey(userId), JSON.stringify({
      customers: cloudData.customers || [],
      orders: cloudData.orders || [],
      monthlySettings: cloudData.monthlySettings || {},
      preferences: {
        settings: cloudData.preferences?.settings || {},
        closingDay: cloudData.preferences?.closingDay || APP_CONFIG.defaultClosingDay,
        productConditions: cloudData.preferences?.productConditions || {}
      }
    }));
  } catch (error) {
    console.warn("同期基準データを保存できませんでした。", error);
  }
}

function getOfflineBaseline(userId) {
  return parseStorageValue(offlineBaselineStorageKey(userId), null) || getUserCacheSnapshot(userId);
}

function updateOfflineBaselineForKey(userId, key, value) {
  if (!userId) return;
  const baseline = getOfflineBaseline(userId);

  if (key === CUSTOMER_STORAGE_KEY) {
    baseline.customers = value;
  } else if (key === ORDER_STORAGE_KEY) {
    baseline.orders = value;
  } else if (key === MONTHLY_SETTINGS_KEY) {
    baseline.monthlySettings = value;
  } else if (key === SETTINGS_KEY) {
    baseline.preferences.settings = value;
  } else if (key === CLOSING_DAY_KEY) {
    baseline.preferences.closingDay = value;
  } else if (key === PRODUCT_CONDITIONS_STORAGE_KEY) {
    baseline.preferences.productConditions = value;
  }

  try {
    localStorage.setItem(offlineBaselineStorageKey(userId), JSON.stringify(baseline));
  } catch (error) {
    console.warn("同期基準データを更新できませんでした。", error);
  }
}

function mergeOfflineRows(baseRows, localRows, cloudRows) {
  const base = new Map((Array.isArray(baseRows) ? baseRows : []).map(row => [String(row.id), row]));
  const local = new Map((Array.isArray(localRows) ? localRows : []).map(row => [String(row.id), row]));
  const cloud = new Map((Array.isArray(cloudRows) ? cloudRows : []).map(row => [String(row.id), row]));
  const ids = new Set([...base.keys(), ...local.keys(), ...cloud.keys()]);
  const rows = [];
  const deletedIds = [];

  ids.forEach(id => {
    const hadBase = base.has(id);
    const hasLocal = local.has(id);
    const hasCloud = cloud.has(id);
    const baseRow = base.get(id);
    const localRow = local.get(id);
    const cloudRow = cloud.get(id);

    if (!hadBase) {
      const row = hasLocal ? localRow : cloudRow;
      if (row) rows.push(row);
      return;
    }

    if (!hasLocal) {
      if (!hasCloud) return;
      if (offlineValuesEqual(cloudRow, baseRow)) {
        deletedIds.push(id);
      } else {
        rows.push(cloudRow);
      }
      return;
    }

    if (!hasCloud) {
      if (!offlineValuesEqual(localRow, baseRow)) rows.push(localRow);
      return;
    }

    rows.push(
      offlineValuesEqual(localRow, baseRow)
        ? cloudRow
        : localRow
    );
  });

  return { rows, deletedIds };
}

function mergeOfflineObject(baseObject, localObject, cloudObject) {
  const base = baseObject && typeof baseObject === "object" ? baseObject : {};
  const local = localObject && typeof localObject === "object" ? localObject : {};
  const cloud = cloudObject && typeof cloudObject === "object" ? cloudObject : {};
  const keys = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(cloud)]);
  const merged = {};
  const deletedKeys = [];

  keys.forEach(key => {
    const hadBase = Object.prototype.hasOwnProperty.call(base, key);
    const hasLocal = Object.prototype.hasOwnProperty.call(local, key);
    const hasCloud = Object.prototype.hasOwnProperty.call(cloud, key);

    if (!hadBase) {
      if (hasLocal) merged[key] = local[key];
      else if (hasCloud) merged[key] = cloud[key];
      return;
    }

    if (!hasLocal) {
      if (!hasCloud) return;
      if (offlineValuesEqual(cloud[key], base[key])) deletedKeys.push(key);
      else merged[key] = cloud[key];
      return;
    }

    if (!hasCloud) {
      if (!offlineValuesEqual(local[key], base[key])) merged[key] = local[key];
      return;
    }

    merged[key] = offlineValuesEqual(local[key], base[key])
      ? cloud[key]
      : local[key];
  });

  return { value: merged, deletedKeys };
}

async function upsertOfflineOrders(supabase, userId, mergeResult) {
  const normalized = mergeResult.rows.map(order => ({
    id: order.id,
    user_id: userId,
    customer_id: order.customerId || null,
    customer_name: order.customerName || "",
    customer_member_number: order.customerMemberNumber || "",
    order_date: order.date || null,
    rank: order.rank || "",
    items: Array.isArray(order.items) ? order.items : [],
    count: Number(order.count || order.quantity || 0),
    total_price: Number(order.totalPrice || 0),
    points: Number(order.points || 0),
    created_at: order.createdAt || new Date().toISOString()
  }));

  if (normalized.length) {
    throwIfSupabaseError(await supabase.from("orders").upsert(normalized, { onConflict: "id" }));
  }
  if (mergeResult.deletedIds.length) {
    throwIfSupabaseError(await supabase.from("orders")
      .delete().eq("user_id", userId).in("id", mergeResult.deletedIds));
  }
}

async function upsertOfflineCustomers(supabase, userId, mergeResult) {
  const normalized = mergeResult.rows.map(customer => ({
    id: customer.id,
    user_id: userId,
    name: customer.name || "",
    member_number: customer.memberNumber || customer.member_number || "",
    rank: customer.rank || "",
    phone: customer.phone || "",
    address: customer.address || "",
    created_at: customer.createdAt || customer.created_at || new Date().toISOString()
  }));

  if (normalized.length) {
    throwIfSupabaseError(await supabase.from("customers").upsert(normalized, { onConflict: "id" }));
  }
  if (mergeResult.deletedIds.length) {
    throwIfSupabaseError(await supabase.from("orders")
      .update({ customer_id: null }).eq("user_id", userId).in("customer_id", mergeResult.deletedIds));
    throwIfSupabaseError(await supabase.from("customers")
      .delete().eq("user_id", userId).in("id", mergeResult.deletedIds));
  }
}

async function syncOfflineMonthlySettings(supabase, userId, mergeResult) {
  const rows = Object.entries(mergeResult.value || {}).map(([monthKey, settings]) => ({
    user_id: userId,
    month_key: monthKey,
    settings
  }));
  if (rows.length) {
    throwIfSupabaseError(await supabase.from("monthly_settings")
      .upsert(rows, { onConflict: "user_id,month_key" }));
  }
  if (mergeResult.deletedKeys.length) {
    throwIfSupabaseError(await supabase.from("monthly_settings")
      .delete().eq("user_id", userId).in("month_key", mergeResult.deletedKeys));
  }
}

async function syncOfflinePreferences(supabase, userId, basePreferences, localPreferences, cloudPreferences) {
  const baseSettings = basePreferences?.settings || {};
  const localSettings = localPreferences?.settings || {};
  const cloudSettings = cloudPreferences?.settings || {};
  const mergedSettings = mergeOfflineObject(baseSettings, localSettings, cloudSettings).value;

  const closingDay = offlineValuesEqual(localPreferences?.closingDay, basePreferences?.closingDay)
    ? cloudPreferences?.closingDay
    : localPreferences?.closingDay;

  const productConditions = offlineValuesEqual(localPreferences?.productConditions, basePreferences?.productConditions)
    ? cloudPreferences?.productConditions
    : localPreferences?.productConditions;

  const preferences = {
    ...(cloudPreferences || {}),
    settings: mergedSettings,
    closingDay: closingDay || APP_CONFIG.defaultClosingDay,
    productConditions: productConditions || {}
  };

  throwIfSupabaseError(await supabase.from("user_preferences")
    .upsert({ user_id: userId, preferences }, { onConflict: "user_id" }));
}

async function syncOfflineChangesForCurrentUser() {
  if (!activeUserId || !isOfflineUserSession || !navigator.onLine) return;
  if (offlineSyncPromise) return offlineSyncPromise;

  const userId = activeUserId;
  offlineSyncPromise = (async () => {
    const supabase = window.supabaseClient;
    if (!supabase) throw new Error("Supabaseに接続できません。");

    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) throw sessionError;
    const user = sessionData?.session?.user;
    if (!user || user.id !== userId || activeUserId !== userId) return;

    await cloudSyncQueue.catch(() => {});

    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (!navigator.onLine || activeUserId !== userId) {
        throw new Error("通信がまだ安定していません。");
      }

      const dirtyKeys = getOfflineDirtyKeys(userId);
      if (!dirtyKeys.length) break;

      setCloudSyncStatus("通信が復帰しました。オフライン中の変更をクラウドに同期しています…");

      const baseline = getOfflineBaseline(userId);
      const localSnapshot = getUserCacheSnapshot(userId);
      const cloudSnapshot = await fetchUserCloudData(supabase, userId);

      if (activeUserId !== userId) return;

      if (dirtyKeys.includes(ORDER_STORAGE_KEY)) {
        const mergedOrders = mergeOfflineRows(
          baseline.orders,
          localSnapshot.orders,
          cloudSnapshot.orders
        );
        await upsertOfflineOrders(supabase, userId, mergedOrders);
      }

      if (dirtyKeys.includes(CUSTOMER_STORAGE_KEY)) {
        const mergedCustomers = mergeOfflineRows(
          baseline.customers,
          localSnapshot.customers,
          cloudSnapshot.customers
        );
        await upsertOfflineCustomers(supabase, userId, mergedCustomers);
      }

      if (dirtyKeys.includes(MONTHLY_SETTINGS_KEY)) {
        const mergedMonthly = mergeOfflineObject(
          baseline.monthlySettings,
          localSnapshot.monthlySettings,
          cloudSnapshot.monthlySettings
        );
        await syncOfflineMonthlySettings(supabase, userId, mergedMonthly);
      }

      if (
        dirtyKeys.includes(SETTINGS_KEY) ||
        dirtyKeys.includes(CLOSING_DAY_KEY) ||
        dirtyKeys.includes(PRODUCT_CONDITIONS_STORAGE_KEY)
      ) {
        await syncOfflinePreferences(
          supabase,
          userId,
          baseline.preferences,
          localSnapshot.preferences,
          cloudSnapshot.preferences
        );
      }

      if (!navigator.onLine || activeUserId !== userId) {
        throw new Error("同期中に通信が切れました。");
      }

      const latestCloudSnapshot = await fetchUserCloudData(supabase, userId);
      saveOfflineBaseline(userId, latestCloudSnapshot);

      const remainingKeys = getOfflineDirtyKeys(userId).filter(key => {
        const savedSnapshot = (() => {
          if (key === CUSTOMER_STORAGE_KEY) return localSnapshot.customers;
          if (key === ORDER_STORAGE_KEY) return localSnapshot.orders;
          if (key === MONTHLY_SETTINGS_KEY) return localSnapshot.monthlySettings;
          if (key === SETTINGS_KEY) return localSnapshot.preferences.settings;
          if (key === CLOSING_DAY_KEY) return localSnapshot.preferences.closingDay;
          if (key === PRODUCT_CONDITIONS_STORAGE_KEY) return localSnapshot.preferences.productConditions;
          return null;
        })();

        const latestLocal = getUserCacheSnapshot(userId);
        const currentSnapshot = (() => {
          if (key === CUSTOMER_STORAGE_KEY) return latestLocal.customers;
          if (key === ORDER_STORAGE_KEY) return latestLocal.orders;
          if (key === MONTHLY_SETTINGS_KEY) return latestLocal.monthlySettings;
          if (key === SETTINGS_KEY) return latestLocal.preferences.settings;
          if (key === CLOSING_DAY_KEY) return latestLocal.preferences.closingDay;
          if (key === PRODUCT_CONDITIONS_STORAGE_KEY) return latestLocal.preferences.productConditions;
          return null;
        })();

        return !offlineValuesEqual(savedSnapshot, currentSnapshot);
      });

      saveOfflineDirtyKeys(userId, remainingKeys);
      if (!remainingKeys.length) break;
    }

    if (activeUserId !== userId) return;
    const remaining = getOfflineDirtyKeys(userId);
    if (remaining.length) {
      throw new Error("一部の変更が続けて行われたため、同期を完了できませんでした。もう一度オンラインにしてお試しください。");
    }

    setCloudSyncStatus("✅ オフライン中の変更をクラウドへ同期しました。");
    isOfflineUserSession = true;
    cloudDataReady = false;
    await activateUserSession(user);
  })()
    .catch(error => {
      console.error("オフライン変更の同期に失敗しました:", error);
      if (activeUserId === userId) {
        isOfflineUserSession = true;
        cloudDataReady = false;
        setCloudSyncStatus("⚠️ オフライン中の変更をまだ同期できません。通信が安定すると再試行します。", true);
      }
    })
    .finally(() => {
      offlineSyncPromise = null;
    });

  return offlineSyncPromise;
}

function loadOfflineUserCache(user, loadError) {
  const cacheKeys = [
    CUSTOMER_STORAGE_KEY,
    ORDER_STORAGE_KEY,
    MONTHLY_SETTINGS_KEY,
    SETTINGS_KEY,
    CLOSING_DAY_KEY,
    PRODUCT_CONDITIONS_STORAGE_KEY
  ];
  const hasCachedData = cacheKeys.some(key =>
    localStorage.getItem(storageKeyForUser(key, user.id)) !== null
  );

  if (!hasCachedData) return false;

  isHydratingCloudData = true;
  customers = readStorage(CUSTOMER_STORAGE_KEY, []);
  if (!Array.isArray(customers)) customers = [];
  productConditions = readStorage(PRODUCT_CONDITIONS_STORAGE_KEY, {});
  settings = {
    theme: APP_CONFIG.defaultTheme,
    font: APP_CONFIG.defaultFont,
    ...readStorage(SETTINGS_KEY, {})
  };

  applyTheme(settings.theme);
  applyFontSize(settings.font);
  saveClosingDay(Number(readStorage(CLOSING_DAY_KEY, APP_CONFIG.defaultClosingDay)) || APP_CONFIG.defaultClosingDay);

  selectedMonth = getTodayMonth();
  const monthInput = document.getElementById("setting-month");
  if (monthInput) monthInput.value = selectedMonth;

  isHydratingCloudData = false;
  cloudDataReady = false;
  isOfflineUserSession = true;

  if (!localStorage.getItem(offlineBaselineStorageKey(user.id))) {
    saveOfflineBaseline(user.id, getUserCacheSnapshot(user.id));
  }
  memberProfile = readCachedMemberProfile(user.id);
  memberManagerProfile = null;
  rmGroupMembers = [];
  renderAccountMemberProfile();

  renderCustomers();
  renderOrderCustomerOptions();
  loadMonthlySettings();
  renderHome();
  renderMonthlyPage();
  populateProductConditionProducts();
  renderProductConditionEditor();
  renderErinaProducts();

  setCloudSyncStatus(
    "⚠️ オフライン中：前回このアカウントで同期したデータを表示しています。変更は端末内のみで、クラウドには保存されません。",
    true
  );
  console.warn("クラウドに接続できないため、アカウント専用の端末内キャッシュを表示します。", loadError);
  return true;
}

async function loadAndActivateUserData(user, version) {
  const supabase = window.supabaseClient;
  if (!supabase) throw new Error("Supabaseに接続できません。");

  setCloudSyncStatus("アカウント専用データを読み込んでいます…");
  let cloudData;
  try {
    cloudData = await fetchUserCloudData(supabase, user.id);
  } catch (fetchError) {
    if (version !== authLoadVersion || activeUserId !== user.id) return;
    if (loadOfflineUserCache(user, fetchError)) return;
    throw fetchError;
  }
  if (version !== authLoadVersion || activeUserId !== user.id) return;

  const migrationOwner = localStorage.getItem(LEGACY_MIGRATION_OWNER_KEY);
  const cloudIsEmpty =
    cloudData.customers.length === 0 &&
    cloudData.orders.length === 0 &&
    Object.keys(cloudData.monthlySettings).length === 0 &&
    Object.keys(cloudData.preferences || {}).length === 0;

  if (!migrationOwner && cloudIsEmpty) {
    cloudData = await migrateLegacyDataToUser(supabase, user.id);
    localStorage.setItem(LEGACY_MIGRATION_OWNER_KEY, user.id);
  } else if (!migrationOwner) {
    // 既にクラウドにデータがある場合、古い端末データを別ユーザーへ混ぜない。
    localStorage.setItem(LEGACY_MIGRATION_OWNER_KEY, user.id);
  }

  if (version !== authLoadVersion || activeUserId !== user.id) return;

  isHydratingCloudData = true;
  isOfflineUserSession = false;
  cacheCloudDataForUser(user.id, cloudData);
  saveOfflineBaseline(user.id, cloudData);
  saveOfflineDirtyKeys(user.id, []);
  customers = cloudData.customers;
  productConditions = cloudData.preferences.productConditions || {};
  settings = {
    theme: APP_CONFIG.defaultTheme,
    font: APP_CONFIG.defaultFont,
    ...(cloudData.preferences.settings || {})
  };

  applyTheme(settings.theme);
  applyFontSize(settings.font);
  saveClosingDay(Number(cloudData.preferences.closingDay) || APP_CONFIG.defaultClosingDay);

  selectedMonth = getTodayMonth();
  const monthInput = document.getElementById("setting-month");
  if (monthInput) monthInput.value = selectedMonth;

  isHydratingCloudData = false;
  cloudDataReady = true;

  renderCustomers();
  renderOrderCustomerOptions();
  loadMonthlySettings();
  renderHome();
  renderMonthlyPage();
  populateProductConditionProducts();
  renderProductConditionEditor();
  renderErinaProducts();
  try {
    await loadMemberProfile(window.supabaseClient);
  } catch (profileError) {
    memberProfile = null;
    memberManagerProfile = null;
    cacheMemberProfile(null);
    renderAccountMemberProfile();
    console.warn("会員コード・紹介ツリー機能の準備ができていません。Supabaseの会員プロフィール設定を確認してください。", profileError);
  }
  // ログイン完了時点ですでにグループ画面を開いている場合も、プロフィール読込後に表示を更新する。
  if (document.getElementById("group-page")?.classList.contains("active")) {
    try {
      await refreshGroupPage();
    } catch (groupError) {
      console.error("ログイン後の紹介ツリー読み込みに失敗しました。", groupError);
      const status=document.getElementById("group-page-status");
      if(status) status.textContent="紹介ツリーを読み込めませんでした："+(groupError?.message||"通信または会員情報を確認してください。");
    }
  }
  setCloudSyncStatus("✅ このアカウント専用のクラウドデータを読み込みました。");
}

async function activateUserSession(user) {
  if (!user) return;
  if (activeUserId === user.id && cloudDataReady) return;
  if (activeUserId === user.id && cloudLoadPromise) return cloudLoadPromise;

  authLoadVersion += 1;
  const version = authLoadVersion;
  activeUserId = user.id;
  cloudDataReady = false;
  cloudLoadPromise = loadAndActivateUserData(user, version);

  try {
    await cloudLoadPromise;
  } catch (error) {
    console.error("ユーザーデータの読み込みに失敗しました:", error);
    if (activeUserId === user.id) {
      customers = [];
      cloudDataReady = false;
      renderCustomers();
      renderHome();
      renderMonthlyPage();
      setCloudSyncStatus("⚠️ クラウドデータを読み込めませんでした。Supabaseのテーブル設定を確認してください。", true);
    }
    throw error;
  } finally {
    cloudLoadPromise = null;
  }
}

function deactivateUserSession() {
  authLoadVersion += 1;
  activeUserId = null;
  memberProfile = null;
  memberManagerProfile = null;
  rmGroupMembers = [];
  referralTreeOrdersByMonth = new Map();
  referralTreeMonthsLoading.clear();
  cloudDataReady = false;
  isOfflineUserSession = false;
  cloudLoadPromise = null;
  customers = [];
  productConditions = readStorage(PRODUCT_CONDITIONS_STORAGE_KEY, {});
  settings = {
    theme: APP_CONFIG.defaultTheme,
    font: APP_CONFIG.defaultFont,
    ...readStorage(SETTINGS_KEY, {})
  };

  isHydratingCloudData = true;
  applyTheme(settings.theme);
  applyFontSize(settings.font);
  isHydratingCloudData = false;

  loadCustomers();
  selectedMonth = getTodayMonth();
  renderCustomers();
  renderOrderCustomerOptions();
  loadMonthlySettings();
  renderHome();
  renderMonthlyPage();
  populateProductConditionProducts();
  renderProductConditionEditor();
  renderErinaProducts();
  renderAccountMemberProfile();
  setCloudSyncStatus("ゲスト利用中：この端末内だけに保存されます。");
}

/* ========================================
   2. アプリ全体の設定
======================================== */

let settings = {
  theme: APP_CONFIG.defaultTheme,
  font: APP_CONFIG.defaultFont,
  ...readStorage(SETTINGS_KEY, {})
};

function saveSettings() {
  writeStorage(SETTINGS_KEY, settings);
}

/* ========================================
   3. 締め日の管理
======================================== */

function getClosingDay() {
  const value = Number(readStorage(CLOSING_DAY_KEY, APP_CONFIG.defaultClosingDay));

  if (
    Number.isInteger(value) &&
    value >= 19 &&
    value <= 26
  ) {
    return value;
  }

  return APP_CONFIG.defaultClosingDay;
}

function saveClosingDay(day) {
  const value = Number(day);

  if (
    !Number.isInteger(value) ||
    value < 19 ||
    value > 26
  ) {
    return false;
  }

  writeStorage(CLOSING_DAY_KEY, value);
  return true;
}

function getValidMonthClosingDay(data) {
  const day = Number(data?.closingDay);

  if (
    Number.isInteger(day) &&
    day >= 19 &&
    day <= 26
  ) {
    return day;
  }

  return getClosingDay();
}

function getEffectiveClosingDay(year, month, closingDay) {
  const lastDay = new Date(year, month, 0).getDate();

  return Math.min(Number(closingDay), lastDay);
}

/*
  月度の考え方

  21日締めの場合
  2026年12月度 = 2026/11/22 ～ 2026/12/21
  2027年1月度  = 2026/12/22 ～ 2027/1/21

  25日締めの場合
  2027年1月度  = 2026/12/26 ～ 2027/1/25
*/

function getTodayMonth() {
  const today = new Date();
  const closingDay = getClosingDay();

  let year = today.getFullYear();
  let month = today.getMonth() + 1;

  if (today.getDate() > closingDay) {
    month++;

    if (month > 12) {
      month = 1;
      year++;
    }
  }

  return `${year}-${String(month).padStart(2, "0")}`;
}

function getMonthDateRange(monthKey, closingDay) {
  const [year, month] = monthKey.split("-").map(Number);

  const endDay = getEffectiveClosingDay(
    year,
    month,
    closingDay
  );

  const endDate = new Date(year, month - 1, endDay);

  const previousMonth = new Date(year, month - 2, 1);

  const previousClosingDay = getEffectiveClosingDay(
    previousMonth.getFullYear(),
    previousMonth.getMonth() + 1,
    closingDay
  );

  const startDate = new Date(
    previousMonth.getFullYear(),
    previousMonth.getMonth(),
    previousClosingDay + 1
  );

  return {
    start: startDate,
    end: endDate
  };
}

function formatDate(date) {
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

function formatMonthLabel(monthKey) {
  const [year, month] = monthKey.split("-").map(Number);

  return `${year}年${month}月度`;
}

function addMonthsToKey(monthKey, amount) {
  const [year, month] = monthKey.split("-").map(Number);
  const date = new Date(year, month - 1 + amount, 1);

  return `${date.getFullYear()}-${String(
    date.getMonth() + 1
  ).padStart(2, "0")}`;
}

/* ========================================
   4. 月度設定データ
======================================== */

function getMonthlySettings() {
  return readStorage(MONTHLY_SETTINGS_KEY, {});
}

function getMonthSettings(monthKey) {
  const allSettings = getMonthlySettings();
  return allSettings[monthKey] || {};
}

function getMonthClosingDay(monthKey) {
  const data = getMonthSettings(monthKey);

  return getValidMonthClosingDay(data);
}

/* ========================================
   5. 集計日の計算
======================================== */

function getReportDates(monthKey, reports, closingDay) {
  const range = getMonthDateRange(monthKey, closingDay);

  let previousDate = new Date(range.start);
  const result = [];

  for (let i = 0; i < 6; i++) {
    const report = reports?.[i] || {};
    const day = Number(report.date);

    if (
      !Number.isInteger(day) ||
      day < 1 ||
      day > 31
    ) {
      result.push(null);
      continue;
    }

    let year = previousDate.getFullYear();
    let month = previousDate.getMonth();

    if (i > 0 && day <= previousDate.getDate()) {
      month++;
    }

    let targetDate = new Date(year, month, day);

    // 月末を超えた日付は月末に補正
    if (targetDate.getMonth() !== new Date(year, month, 1).getMonth()) {
      targetDate = new Date(year, month + 1, 0);
    }

    result.push(targetDate);
    previousDate = targetDate;
  }

  return result;
}

/* ========================================
   6. 画面切り替え
======================================== */

function changePage(pageName) {
  document.querySelectorAll(".page").forEach(page => {
    page.classList.remove("active");
  });

  document.querySelectorAll(".nav-item").forEach(button => {
    button.classList.remove("active");
  });

  const targetPage = document.getElementById(`${pageName}-page`);
  const targetButton = document.querySelector(
    `[data-page="${pageName}"]`
  );

  if (!targetPage || !targetButton) return;

  targetPage.classList.add("active");
  targetButton.classList.add("active");
  if (pageName === "group") refreshGroupPage().catch(error => { console.error("グループ実績の読み込みに失敗しました。",error); const status=document.getElementById("group-page-status"); if(status) status.textContent="グループ実績を読み込めませんでした。"+(error?.message||""); });

  window.scrollTo({
    top: 0,
    behavior: "smooth"
  });

  if (pageName === "home") {
    renderHome();
  }

  if (pageName === "monthly") {
    renderMonthlyPage();
    renderAccountMemberProfile();
    if (isMemberProfileComplete()) refreshRMGroupDashboard();
  }
  if (pageName === "account") {
    renderAccountMemberProfile();
  }
}

document.querySelectorAll(".nav-item").forEach(button => {
  button.addEventListener("click", () => {
    changePage(button.dataset.page);
  });
});

/* ========================================
   7. デザインテーマ
======================================== */

function applyTheme(theme) {
  const availableThemes = [
    "simple",
    "dark",
    "luxury",
    "natural",
    "sakura",
    "lavender",
    "mint"
  ];

  if (!availableThemes.includes(theme)) {
    theme = APP_CONFIG.defaultTheme;
  }

  settings.theme = theme;

  if (theme === "simple") {
    document.body.removeAttribute("data-theme");
  } else {
    document.body.dataset.theme = theme;
  }

  document.querySelectorAll(".theme-option").forEach(button => {
    button.classList.toggle(
      "active",
      button.dataset.theme === theme
    );
  });

  saveSettings();
}

document.querySelectorAll(".theme-option").forEach(button => {
  button.addEventListener("click", () => {
    applyTheme(button.dataset.theme);
  });
});

/* ========================================
   8. 文字サイズ
======================================== */

function applyFontSize(font) {
  const availableFonts = [
    "small",
    "normal",
    "large",
    "extra-large"
  ];

  if (!availableFonts.includes(font)) {
    font = APP_CONFIG.defaultFont;
  }

  settings.font = font;
  document.body.dataset.font = font;

  document.querySelectorAll(".font-options button").forEach(button => {
    button.classList.toggle(
      "active",
      button.dataset.font === font
    );
  });

  saveSettings();
}

document.querySelectorAll(".font-options button").forEach(button => {
  button.addEventListener("click", () => {
    applyFontSize(button.dataset.font);
  });
});

/* ========================================
   9. 顧客管理
======================================== */

let customers = [];

function loadCustomers() {
  const saved = readStorage(CUSTOMER_STORAGE_KEY, []);
  customers = Array.isArray(saved) ? saved : [];
}

function saveCustomers() {
  writeStorage(CUSTOMER_STORAGE_KEY, customers);
}



function getCustomerOrderSummary(customerId, allOrders = getOrders()) {
  const targetId = String(customerId || "");
  const orders = allOrders.filter(order => String(order.customerId || "") === targetId);
  const summary = { orderCount: orders.length, itemCount: 0, totalPrice: 0, totalPoints: 0, latestOrder: null };

  orders.forEach(order => {
    const items = Array.isArray(order.items) ? order.items : [];
    const itemCount = items.length
      ? items.reduce((sum, item) => sum + (isPromotionalProduct(item) ? 0 : Math.max(0, Number(item.quantity || 0))), 0)
      : Math.max(0, Number(order.count ?? order.quantity ?? 0));
    const storedPrice = Number(order.totalPrice);
    const orderPrice = order.totalPrice != null && Number.isFinite(storedPrice)
      ? storedPrice
      : items.reduce((sum, item) => sum + Number(item.unitPrice || 0) * Number(item.quantity || 0), 0);
    const storedPoints = Number(order.points);
    const orderPoints = items.length
      ? items.reduce((sum, item) => sum + (isPromotionalProduct(item) ? 0 : Number(item.unitPoints || 0) * Number(item.quantity || 0)), 0)
      : (order.points != null && Number.isFinite(storedPoints) ? storedPoints : 0);

    summary.itemCount += itemCount;
    summary.totalPrice += Math.max(0, orderPrice);
    summary.totalPoints += Math.max(0, orderPoints);

    const orderDate = getOrderDate(order);
    const latestDate = summary.latestOrder ? getOrderDate(summary.latestOrder) : null;
    if (orderDate && (!latestDate || orderDate > latestDate)) summary.latestOrder = order;
  });

  return summary;
}

function formatCustomerOrderDate(order) {
  if (!order) return "購入履歴なし";
  const value = String(order.date || order.createdAt || "");
  const parts = value.slice(0, 10).split("-");
  if (parts.length === 3 && parts.every(part => /^\d+$/.test(part))) {
    return parts[0] + "/" + Number(parts[1]) + "/" + Number(parts[2]);
  }
  return value || "日付未設定";
}

function appendCustomerSummary(container, summary) {
  const summaryArea = document.createElement("div");
  summaryArea.className = "customer-summary";
  const entries = [
    ["購入回数", summary.orderCount + "回"],
    ["累計個数", summary.itemCount.toLocaleString("ja-JP") + "個"],
    ["累計金額", summary.totalPrice.toLocaleString("ja-JP") + "円"],
    ["累計ポイント", summary.totalPoints.toFixed(2) + "pt"],
    ["最終購入日", formatCustomerOrderDate(summary.latestOrder)]
  ];

  entries.forEach((entry, index) => {
    const item = document.createElement("div");
    item.className = index === 4 ? "customer-summary-item customer-summary-last" : "customer-summary-item";
    const label = document.createElement("span");
    label.textContent = entry[0];
    const value = document.createElement("strong");
    value.textContent = entry[1];
    item.append(label, value);
    summaryArea.appendChild(item);
  });
  container.appendChild(summaryArea);
}

function renderCustomers() {
  const list = document.getElementById("customer-list");
  const search = document.getElementById("customer-search");
  if (!list) return;
  populateCustomerRelationshipOptions();

  const keyword = search?.value.trim().toLocaleLowerCase("ja-JP") || "";
  const allOrders = getOrders();
  const filtered = customers.filter(customer => {
    const searchableValues = [customer.name, customer.memberNumber, customer.rank, customer.phone];
    return searchableValues.some(value => String(value || "").toLocaleLowerCase("ja-JP").includes(keyword));
  });

  list.replaceChildren();

  // 一般購入（会員登録なし）の注文履歴
  const generalCard = document.createElement("div");
  generalCard.className = "customer-card customer-card-general";
  const generalInfo = document.createElement("div");
  generalInfo.className = "customer-info";
  const generalTitle = document.createElement("strong");
  generalTitle.textContent = "一般購入（会員登録なし）";
  generalInfo.appendChild(generalTitle);
  generalCard.appendChild(generalInfo);
  appendCustomerSummary(generalCard, getCustomerOrderSummary("", allOrders));

  const generalHistoryButton = document.createElement("button");
  generalHistoryButton.type = "button";
  generalHistoryButton.className = "customer-history-toggle";
  generalHistoryButton.textContent = "一般購入の注文履歴を見る";
  const generalHistoryArea = document.createElement("div");
  generalHistoryArea.className = "customer-order-history";
  generalHistoryArea.hidden = true;
  generalHistoryButton.addEventListener("click", () => {
    generalHistoryArea.hidden = !generalHistoryArea.hidden;
    generalHistoryButton.textContent = generalHistoryArea.hidden ? "一般購入の注文履歴を見る" : "注文履歴を閉じる";
    if (!generalHistoryArea.hidden) renderCustomerOrders("", generalHistoryArea);
  });
  generalCard.append(generalHistoryButton, generalHistoryArea);
  list.appendChild(generalCard);

  if (filtered.length === 0) {
    const message = document.createElement("p");
    message.textContent = customers.length === 0 ? "まだ顧客が登録されていません。" : "該当するお客様はいません。";
    list.appendChild(message);
    return;
  }

  filtered.forEach(customer => {
    const card = document.createElement("div");
    card.className = "customer-card";
    const info = document.createElement("div");
    info.className = "customer-info";
    const name = document.createElement("strong");
    name.textContent = customer.name + (String(customer.id) === String(activeUserId) ? "（自己購入分）" : "");
    const rank = document.createElement("p");
    rank.textContent = "ランク：" + (customer.rank || "未設定");
    info.append(name, rank);

    if (customer.memberNumber) {
      const memberNumber = document.createElement("p");
      memberNumber.textContent = "会員番号：" + customer.memberNumber;
      info.appendChild(memberNumber);
    }
    if (customer.phone) {
      const phone = document.createElement("p");
      phone.textContent = "電話番号：" + customer.phone;
      info.appendChild(phone);
    }
    if (customer.address) {
      const address = document.createElement("p");
      address.textContent = "住所：" + customer.address;
      info.appendChild(address);
    }

    card.appendChild(info);
    appendCustomerSummary(card, getCustomerOrderSummary(customer.id, allOrders));

    const actions = document.createElement("div");
    actions.className = "customer-actions";
    const editButton = document.createElement("button");
    editButton.type = "button";
    editButton.textContent = "編集";
    editButton.addEventListener("click", () => editCustomer(customer.id));
    actions.appendChild(editButton);
    if (String(customer.id) !== String(activeUserId)) {
      const deleteButton = document.createElement("button");
      deleteButton.type = "button";
      deleteButton.textContent = "削除";
      deleteButton.addEventListener("click", () => deleteCustomer(customer.id));
      actions.appendChild(deleteButton);
    }

    const historyButton = document.createElement("button");
    historyButton.type = "button";
    historyButton.className = "customer-history-toggle";
    historyButton.textContent = "注文履歴を見る";
    const historyArea = document.createElement("div");
    historyArea.className = "customer-order-history";
    historyArea.hidden = true;
    historyButton.addEventListener("click", () => {
      historyArea.hidden = !historyArea.hidden;
      historyButton.textContent = historyArea.hidden ? "注文履歴を見る" : "注文履歴を閉じる";
      if (!historyArea.hidden) renderCustomerOrders(customer.id, historyArea);
    });

    card.append(actions, historyButton, historyArea);
    list.appendChild(card);
  });
}



/* ========================================
   顧客別注文履歴・変更・削除
======================================== */

function renderCustomerOrders(customerId, container) {
  const orders = getOrders()
    .filter(order => order.customerId === customerId)
    .sort((a, b) => new Date(b.date) - new Date(a.date));

  container.replaceChildren();

  if (orders.length === 0) {
    container.textContent = "注文履歴はありません。";
    return;
  }

  orders.forEach(order => {
    const orderCard = document.createElement("div");
    orderCard.className = "customer-order-card";

    const date = document.createElement("strong");
    date.textContent = order.date || "日付未設定";
    orderCard.appendChild(date);

    // 会員番号（登録されている場合のみ表示）
if (order.customerMemberNumber) {
  const memberNumber = document.createElement("p");
  memberNumber.textContent = `会員番号：${order.customerMemberNumber}`;
  orderCard.appendChild(memberNumber);
}

    const items = document.createElement("div");

    if (Array.isArray(order.items)) {
      order.items.forEach((product, index) => {
        const productRow = document.createElement("div");

        const productName = document.createElement("p");
        const promoItem = isPromotionalProduct(product);
        const lineTotal = Number(product.subtotal ?? Number(product.unitPrice || 0) * Number(product.quantity || 0));
        productName.textContent = promoItem
          ? `${product.name} × ${product.quantity}個 / ${lineTotal.toLocaleString("ja-JP")}円（販促品・個数/pt対象外）`
          : `${product.name} × ${product.quantity}個`;

        const editButton = document.createElement("button");
        editButton.type = "button";
        editButton.textContent = "数量変更";

        editButton.addEventListener("click", () => {
          const input = prompt(
            `${product.name}の新しい数量を入力してください。\n0を入力すると、この商品を注文から削除します。`,
            product.quantity
          );

          if (input === null) return;

          const quantity = Math.floor(Number(input));

          if (!Number.isFinite(quantity) || quantity < 0 || quantity > 999) {
            alert("0〜999の範囲で入力してください。");
            return;
          }

          const currentOrders = getOrders();
          const target = currentOrders.find(item => item.id === order.id);

          if (!target || !Array.isArray(target.items)) return;

          if (quantity === 0) {
            target.items.splice(index, 1);
          } else {
            target.items[index].quantity = quantity;
          }

          if (target.items.length === 0) {
            if (!confirm("商品がなくなります。この注文全体を削除しますか？")) {
              return;
            }

            const updatedOrders = currentOrders.filter(
              item => item.id !== order.id
            );
            writeStorage(ORDER_STORAGE_KEY, updatedOrders);
          } else {
            recalculateOrder(target);
            writeStorage(ORDER_STORAGE_KEY, currentOrders);
          }

          renderHome();
          renderMonthlyPage();
          renderCustomerOrders(customerId, container);
        });

        productRow.append(productName, editButton);
        items.appendChild(productRow);
      });
    }

    const total = document.createElement("p");
    total.textContent =
      `集計対象：${order.count || 0}個 / ${Number(order.points || 0).toFixed(2)}pt / 注文金額：${Number(order.totalPrice || 0).toLocaleString("ja-JP")}円`;

    const printButton = document.createElement("button");
    printButton.type = "button";
    printButton.className = "print-order-button";
    printButton.textContent = "明細を印刷・PDF保存";
    printButton.addEventListener("click", () => printOrderReceipt(order.id));

    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.textContent = "この注文を削除";

    deleteButton.addEventListener("click", () => {
      if (!confirm("この注文を削除しますか？\n月度実績からも除外されます。")) {
        return;
      }

      const updatedOrders = getOrders().filter(
        item => item.id !== order.id
      );

      writeStorage(ORDER_STORAGE_KEY, updatedOrders);

      renderHome();
      renderMonthlyPage();
      renderCustomerOrders(customerId, container);
    });

    const applicationPdfButton = document.createElement("button");
    applicationPdfButton.type = "button";
    applicationPdfButton.className = "application-form-pdf-button";
    applicationPdfButton.textContent = "申込書PDFを保存";
    applicationPdfButton.addEventListener("click", () => window.downloadERINAApplicationFormPDF?.(order.id));
    orderCard.append(items, total, printButton, applicationPdfButton, deleteButton);
    container.appendChild(orderCard);
  });
}

function recalculateOrder(order) {
  order.count = order.items.reduce(
    (sum, item) => sum + (isPromotionalProduct(item) ? 0 : Number(item.quantity || 0)), 0
  );

  order.quantity = order.count;
  order.totalPrice = 0;
  order.points = 0;

  order.items.forEach(item => {
    const isPromo = isPromotionalProduct(item);
    item.subtotal = Number(item.unitPrice || 0) * Number(item.quantity || 0);
    item.subtotalPoints = isPromo
      ? 0
      : Number(item.unitPoints || 0) * Number(item.quantity || 0);

    if (isPromo) item.unitPoints = 0;
    order.totalPrice += item.subtotal;
    if (!isPromo) order.points += item.subtotalPoints;
  });
}

function populateCustomerRelationshipOptions() {
  const configs=[["customer-existing-select","新しいお客様を入力"],["customer-referrer-select","紹介者を選択しない"]];
  configs.forEach(([id,label])=>{const el=document.getElementById(id);if(!el)return;const old=el.value;el.replaceChildren();const blank=document.createElement("option");blank.value="";blank.textContent=label;el.appendChild(blank);customers.forEach(c=>{const o=document.createElement("option");o.value=c.id;o.textContent=c.name+(c.memberNumber?" / "+c.memberNumber:"");el.appendChild(o);});if([...el.options].some(o=>o.value===old))el.value=old;});
}
function addCustomer() {
  const nameInput = document.getElementById("customer-name");
  const rankInput = document.getElementById("customer-rank");
  const phoneInput = document.getElementById("customer-phone");
  const addressInput = document.getElementById("customer-address");
  const numberInput = document.getElementById("customer-number");

  const name = nameInput.value.trim();

  if (!name) {
    alert("お客様のお名前を入力してください。");
    return;
  }

  const referrer=customers.find(c=>String(c.id)===String(document.getElementById("customer-referrer-select")?.value||""));
  customers.push({
    id: createRecordId(),
    name,
    rank: rankInput.value,
    phone: phoneInput.value.trim(),
    address: addressInput.value.trim(),
memberNumber: numberInput.value.trim(),
referrerCustomerId: referrer?.id || "",
referrerName: referrer?.name || document.getElementById("customer-referrer-name")?.value.trim() || "",
referrerMemberNumber: referrer?.memberNumber || document.getElementById("customer-referrer-number")?.value.trim() || "",
createdAt: new Date().toISOString()
  });

saveCustomers();
renderCustomers();
renderOrderCustomerOptions();

  nameInput.value = "";
  phoneInput.value = "";
  addressInput.value = "";
numberInput.value = "";

  ["customer-existing-select","customer-referrer-select","customer-referrer-name","customer-referrer-number"].forEach(id=>{const el=document.getElementById(id);if(el)el.value="";});
  populateCustomerRelationshipOptions();
  alert("お客様を登録しました。");
}


function editCustomer(id) {
  const customer = customers.find(item => item.id === id);
  if (!customer) return;

  const newName = prompt(
    "お名前を変更してください。",
    customer.name || ""
  );
  const newMemberNumber = prompt(
  "会員番号を入力してください（一般購入の場合は空欄）",
  customer.memberNumber || ""
);

if (newMemberNumber === null) return;
  if (newName === null || !newName.trim()) return;

  const validRanks = [
    "ホワイト",
    "イエロー",
    "グリーン",
    "アンバー",
    "MIT Jr.",
    "MIT",
    "DM",
    "RM"
  ];

  const newRank = prompt(
    "ランクを入力してください。\nホワイト / イエロー / グリーン / アンバー / MIT Jr. / MIT / DM / RM",
    customer.rank || "ホワイト"
  );
  if (newRank === null) return;

  if (!validRanks.includes(newRank.trim())) {
    alert("正しいランクを入力してください。");
    return;
  }

  const newPhone = prompt(
    "電話番号を変更してください。\n空欄にすると削除できます。",
    customer.phone || ""
  );
  if (newPhone === null) return;

  const newAddress = prompt(
    "住所を変更してください。\n空欄にすると削除できます。",
    customer.address || ""
  );
  if (newAddress === null) return;

  customer.name = newName.trim();
  customer.memberNumber = newMemberNumber.trim();
  customer.rank = newRank.trim();
  customer.phone = newPhone.trim();
  customer.address = newAddress.trim();

  saveCustomers();
  renderCustomers();
  renderOrderCustomerOptions();

  alert("顧客情報を更新しました。");
}


function deleteCustomer(id) {
  const customer = customers.find(item => item.id === id);
  if (!customer) return;
  if (activeUserId && String(id) === String(activeUserId)) {
    alert("自己購入分の顧客情報はアカウント画面から変更してください。"); return;
  }

  if (!confirm(`${customer.name} さんを削除しますか？`)) {
    return;
  }

  // 顧客を削除する前に、関連注文の顧客IDを外して注文履歴を残す。
  const relatedOrders = getOrders();
  let hasRelatedOrder = false;
  relatedOrders.forEach(order => {
    if (String(order.customerId || "") === String(id)) {
      order.customerId = "";
      hasRelatedOrder = true;
    }
  });
  if (hasRelatedOrder) {
    writeStorage(ORDER_STORAGE_KEY, relatedOrders);
  }

  customers = customers.filter(item => item.id !== id);

  saveCustomers();
  renderCustomers();

  alert("顧客を削除しました。");
}

document
  .getElementById("add-customer-button")
  ?.addEventListener("click", addCustomer);

document
  .getElementById("customer-search")
  ?.addEventListener("input", renderCustomers);

/* ========================================
   10. 注文データの読み込み
======================================== */

function getOrders() {
  const saved = readStorage(ORDER_STORAGE_KEY, []);
  return Array.isArray(saved) ? saved : [];
}

function getOrderDate(order) {
  const value = order.date || order.createdAt;

  if (!value) return null;

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return null;

  return date;
}

function getOrderTotals(monthKey, closingDay) {
  const range = getMonthDateRange(monthKey, closingDay);
  const orders = getOrders();
  let count = 0;
  let points = 0;

  // This account's own orders are stored in its private local/cloud data.
  orders.forEach(order => {
    const date = getOrderDate(order);
    if (!date || date < range.start || date > range.end) return;
    count += Number(order.count || order.quantity || 0);
    points += Number(order.points || 0);
  });

  // Downline orders are fetched through the ancestor-only RLS policy and cached per month.
  const descendants = referralTreeOrdersByMonth.get(monthKey) || [];
  descendants.forEach(order => {
    const date = new Date(String(order.order_date || order.created_at || "").slice(0,10) + "T00:00:00");
    if (Number.isNaN(date.getTime()) || date < range.start || date > range.end) return;
    count += Number(order.count || 0);
    points += Number(order.points || 0);
  });
  return { count, points };
}

function getReportTotals(monthKey, reportDate, closingDay) {
  const orders = getOrders();
  const range = getMonthDateRange(monthKey, closingDay);
  if (!reportDate) return { count: 0, points: 0 };

  let count = 0;
  let points = 0;
  orders.forEach(order => {
    const date = getOrderDate(order);
    if (!date || date < range.start || date > reportDate) return;
    count += Number(order.count || order.quantity || 0);
    points += Number(order.points || 0);
  });

  const descendants = referralTreeOrdersByMonth.get(monthKey) || [];
  descendants.forEach(order => {
    const date = new Date(String(order.order_date || order.created_at || "").slice(0,10) + "T00:00:00");
    if (Number.isNaN(date.getTime()) || date < range.start || date > reportDate) return;
    count += Number(order.count || 0);
    points += Number(order.points || 0);
  });
  return { count, points };
}

/* ========================================
   11. ホーム画面の表示
======================================== */

function ensureReferralTreeMonthLoaded(monthKey) {
  if(!activeUserId||!cloudDataReady||!isMemberProfileComplete()) return;
  if(referralTreeOrdersByMonth.has(monthKey)||referralTreeMonthsLoading.has(monthKey)) return;
  referralTreeMonthsLoading.add(monthKey);
  (async()=>{
    // If another month is currently loading, wait for it before starting this one.
    if(rmGroupRefreshPromise) await rmGroupRefreshPromise.catch(()=>{});
    if(referralTreeOrdersByMonth.has(monthKey)) return;
    const monthInput=document.getElementById("rm-group-month");
    if(monthInput) monthInput.value=monthKey;
    await refreshRMGroupDashboard(monthKey);
  })().catch(error=>{
    console.warn("紹介ツリーの月度集計を読み込めませんでした。",error);
  }).finally(()=>{
    referralTreeMonthsLoading.delete(monthKey);
  });
}

function renderHome() {
  const monthKey = getTodayMonth();
  ensureReferralTreeMonthLoaded(monthKey);
  const data = getMonthSettings(monthKey);
  const closingDay = getValidMonthClosingDay(data);

  const monthLabel = formatMonthLabel(monthKey);

  const currentMonth = document.getElementById("current-month");
  const reportMonth = document.getElementById("home-report-month");

  if (currentMonth) currentMonth.textContent = monthLabel;
  if (reportMonth) reportMonth.textContent = monthLabel;

  const goalCount = Number(data.goalCount || 0);
  const goalPoints = Number(data.goalPoints || 0);

  const totals = getOrderTotals(monthKey, closingDay);

  setText("actual-count-label", isMemberProfileComplete() ? "合計個数" : "販売個数");
  setText("actual-points-label", isMemberProfileComplete() ? "合計ポイント" : "獲得ポイント");
  setText("goal-count", `${goalCount}個`);
  setText("actual-count", `${totals.count}個`);
  setText("goal-points", `${goalPoints}pt`);
  setText("actual-points", `${totals.points.toFixed(2)}pt`);

  const countRate = goalCount > 0
    ? totals.count / goalCount * 100
    : 0;

  const pointsRate = goalPoints > 0
    ? totals.points / goalPoints * 100
    : 0;

  setProgress("count-progress", "count-progress-label", countRate);
  setProgress("points-progress", "points-progress-label", pointsRate);

  renderReportPerformance(monthKey, data, closingDay);
  renderNextReport(monthKey, data, closingDay);
  renderRecentOrders();
}

function setText(id, value) {
  const element = document.getElementById(id);
  if (element) element.textContent = value;
}

function setProgress(barId, labelId, rate) {
  const bar = document.getElementById(barId);
  const label = document.getElementById(labelId);

  const displayRate = Math.min(100, Math.max(0, rate));

  if (bar) {
    bar.style.width = `${displayRate}%`;
  }

  if (label) {
    label.textContent = `${rate.toFixed(1)}%`;
  }
}

/* ========================================
   12. 6回の集計実績
======================================== */

function renderReportPerformance(monthKey, data, closingDay) {
  const tbody = document.getElementById("report-performance-list");
  if (!tbody) return;

  tbody.replaceChildren();

  const reports = data.reports || [];
  const reportDates = getReportDates(
    monthKey,
    reports,
    closingDay
  );

  for (let i = 0; i < 6; i++) {
    const report = reports[i] || {};
    const date = reportDates[i];

    const totals = getReportTotals(
      monthKey,
      date,
      closingDay
    );

    const row = document.createElement("tr");

    const values = [
      `第${i + 1}回`,
      date ? formatDate(date) : "未設定",
      report.goal !== "" && report.goal != null
        ? `${report.goal}個`
        : "未設定",
      `${totals.count}個`,
      `${totals.points.toFixed(2)}pt`
    ];

    values.forEach(value => {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.appendChild(cell);
    });

    tbody.appendChild(row);
  }
}

/* ========================================
   13. 次回集計予定
======================================== */

function renderNextReport(monthKey, data, closingDay) {
  const element = document.getElementById("next-report");
  if (!element) return;

  const reports = data.reports || [];
  const dates = getReportDates(monthKey, reports, closingDay);

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  let nextIndex = -1;

  for (let i = 0; i < dates.length; i++) {
    if (dates[i] && dates[i] >= today) {
      nextIndex = i;
      break;
    }
  }

  if (nextIndex === -1) {
    element.textContent = "今月の集計予定は終了しました。";
    return;
  }

  const date = dates[nextIndex];

  element.textContent =
    `第${nextIndex + 1}回：${formatDate(date)}（予定）`;
}

/* ========================================
   14. 最近の注文
======================================== */

function renderRecentOrders() {
  const container = document.getElementById("recent-orders");
  if (!container) return;

  const orders = getOrders()
    .slice()
    .sort((a, b) => {
      return new Date(b.date || b.createdAt) -
        new Date(a.date || a.createdAt);
    })
    .slice(0, 5);

  container.replaceChildren();

  if (orders.length === 0) {
    const message = document.createElement("p");
    message.textContent = "まだ注文がありません。";
    container.appendChild(message);
    return;
  }

  orders.forEach(order => {
    const item = document.createElement("div");
    item.className = "recent-order-item";

    const name = document.createElement("strong");
    name.textContent = order.customerName || "お客様";

    const detail = document.createElement("p");
    detail.textContent =
      `${order.productName || "商品"} / ${order.count || order.quantity || 0}個`;

    const points = document.createElement("p");
    points.textContent = `${Number(order.points || 0).toFixed(2)}pt`;

    item.append(name, detail, points);
    container.appendChild(item);
  });
}

/* ========================================
   15. 月度別画面
======================================== */

let selectedMonth = getTodayMonth();

function renderMonthlyPage() {
  ensureReferralTreeMonthLoaded(selectedMonth);
  const monthLabel = document.getElementById("selected-month");
  const container = document.getElementById("monthly-content");

  if (!container) return;

  if (monthLabel) {
    monthLabel.textContent = formatMonthLabel(selectedMonth);
  }

  const data = getMonthSettings(selectedMonth);
  const closingDay = getValidMonthClosingDay(data);

  const range = getMonthDateRange(selectedMonth, closingDay);
  const totals = getOrderTotals(selectedMonth, closingDay);

  const reports = data.reports || [];
  const reportDates = getReportDates(
    selectedMonth,
    reports,
    closingDay
  );

  container.replaceChildren();

  const summary = document.createElement("div");
  summary.className = "monthly-summary";

  const period = document.createElement("p");
  period.textContent =
    `対象期間：${formatDate(range.start)} ～ ${formatDate(range.end)}`;

  const count = document.createElement("p");
  count.id = "monthly-summary-count";
  count.textContent =
    `${isMemberProfileComplete() ? "合計個数" : "販売個数"}：${totals.count}個 / 目標：${data.goalCount || 0}個`;

  const points = document.createElement("p");
  points.id = "monthly-summary-points";
  points.textContent =
    `${isMemberProfileComplete() ? "合計ポイント" : "獲得ポイント"}：${totals.points.toFixed(2)}pt / 目標：${data.goalPoints || 0}pt`;

  summary.append(period, count, points);
  container.appendChild(summary);

  const printMonthButton = document.createElement("button");
  printMonthButton.type = "button";
  printMonthButton.className = "print-monthly-button";
  printMonthButton.textContent = "月度レポートを印刷・PDF保存";
  printMonthButton.addEventListener("click", printMonthlyReport);
  container.appendChild(printMonthButton);

  const tableWrapper = document.createElement("div");
  tableWrapper.className = "table-wrapper";

  const table = document.createElement("table");
  table.className = "performance-table";

  const thead = document.createElement("thead");
  const headerRow = document.createElement("tr");

  [
    "集計回",
    "集計日",
    "目標個数",
    "実績個数",
    "獲得pt"
  ].forEach(label => {
    const th = document.createElement("th");
    th.textContent = label;
    headerRow.appendChild(th);
  });

  thead.appendChild(headerRow);

  const tbody = document.createElement("tbody");

  for (let i = 0; i < 6; i++) {
    const report = reports[i] || {};
    const date = reportDates[i];

    const result = getReportTotals(
      selectedMonth,
      date,
      closingDay
    );

    const row = document.createElement("tr");

    [
      `第${i + 1}回`,
      date ? formatDate(date) : "未設定",
      report.goal !== "" && report.goal != null
        ? `${report.goal}個`
        : "未設定",
      `${result.count}個`,
      `${result.points.toFixed(2)}pt`
    ].forEach(value => {
      const td = document.createElement("td");
      td.textContent = value;
      row.appendChild(td);
    });

    tbody.appendChild(row);
  }

  table.append(thead, tbody);
  tableWrapper.appendChild(table);
  container.appendChild(tableWrapper);
}

document.getElementById("prev-month")?.addEventListener("click", () => {
  selectedMonth = addMonthsToKey(selectedMonth, -1);
  renderMonthlyPage();
});

document.getElementById("next-month")?.addEventListener("click", () => {
  selectedMonth = addMonthsToKey(selectedMonth, 1);
  renderMonthlyPage();
});

/* ========================================
   16. 月度設定の読み込み
======================================== */

function loadMonthlySettings() {
  const monthInput = document.getElementById("setting-month");
  if (!monthInput) return;

  if (!monthInput.value) {
    monthInput.value = getTodayMonth();
  }

  const month = monthInput.value;
  const allSettings = getMonthlySettings();
  const data = allSettings[month] || {};

  const goalCountInput = document.getElementById("monthly-goal-count");
  const goalPointsInput = document.getElementById("monthly-goal-points");
  const closingSelect = document.getElementById("monthly-closing-day");

  if (goalCountInput) {
    goalCountInput.value = data.goalCount ?? "";
  }

  if (goalPointsInput) {
    goalPointsInput.value = data.goalPoints ?? "";
  }

  if (closingSelect) {
    const savedClosingDay = Number(data.closingDay);

    const validClosingDay =
      Number.isInteger(savedClosingDay) &&
      savedClosingDay >= 19 &&
      savedClosingDay <= 26;

    closingSelect.value = String(
      validClosingDay
        ? savedClosingDay
        : getClosingDay()
    );
  }

  for (let i = 1; i <= 6; i++) {
    const report = data.reports?.[i - 1] || {};

    const dateInput = document.getElementById(`report-date-${i}`);
    const goalInput = document.getElementById(`report-goal-${i}`);

    if (dateInput) dateInput.value = report.date ?? "";
    if (goalInput) goalInput.value = report.goal ?? "";
  }

  const message = document.getElementById("monthly-settings-message");

  if (message) {
    message.textContent = "";
  }
}

/* ========================================
   17. 月度設定の保存
======================================== */

function saveMonthlySettings() {
  const month = document.getElementById("setting-month")?.value;

  if (!month) {
    alert("対象月度を選択してください。");
    return;
  }

  const closingDay = Number(
    document.getElementById("monthly-closing-day")?.value
  );

  if (
    !Number.isInteger(closingDay) ||
    closingDay < 19 ||
    closingDay > 26
  ) {
    alert("締め日は19日〜26日の中から選択してください。");
    return;
  }

  const goalCount = document.getElementById("monthly-goal-count").value;
  const goalPoints = document.getElementById("monthly-goal-points").value;

  const reports = [];

  for (let i = 1; i <= 6; i++) {
    const date = document.getElementById(`report-date-${i}`).value;
    const goal = document.getElementById(`report-goal-${i}`).value;

    if (date !== "") {
      const day = Number(date);

      if (
        !Number.isInteger(day) ||
        day < 1 ||
        day > 31
      ) {
        alert(`第${i}回の集計日を正しく入力してください。`);
        return;
      }
    }

    reports.push({
      date: date === "" ? "" : Number(date),
      goal: goal === "" ? "" : Number(goal)
    });
  }

  const allSettings = getMonthlySettings();

  allSettings[month] = {
    ...allSettings[month],
    goalCount: goalCount === "" ? "" : Number(goalCount),
    goalPoints: goalPoints === "" ? "" : Number(goalPoints),
    closingDay,
    reports
  };

  writeStorage(MONTHLY_SETTINGS_KEY, allSettings);
  saveClosingDay(closingDay);

  const message = document.getElementById("monthly-settings-message");

  if (message) {
    message.textContent = "✅ 月度設定を保存しました。";
  }

  // 現在の月度を更新
  selectedMonth = getTodayMonth();

  renderHome();
  renderMonthlyPage();

  alert("月度設定を保存しました！");
}

document
  .getElementById("save-monthly-settings")
  ?.addEventListener("click", saveMonthlySettings);

document
  .getElementById("setting-month")
  ?.addEventListener("change", loadMonthlySettings);

/* ========================================
   18. データバックアップ・CSV出力
======================================== */

function getBackupFileTimestamp() {
  const now = new Date();
  const pad = value => String(value).padStart(2, "0");
  return String(now.getFullYear()) + pad(now.getMonth() + 1) + pad(now.getDate()) + "-" + pad(now.getHours()) + pad(now.getMinutes());
}

function downloadErinaFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function csvCell(value) {
  let text = value == null ? "" : String(value);
  const trimmed = text.trimStart();
  if (["=", "+", "-", "@"].some(prefix => trimmed.startsWith(prefix))) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function downloadCsvFile(filename, rows) {
  const csv = "\uFEFF" + rows.map(row => row.map(csvCell).join(",")).join("\r\n");
  downloadErinaFile(filename, csv, "text/csv;charset=utf-8");
}

function exportFullBackup() {
  const backup = {
    app: "ERINA BUSINESS",
    backupVersion: 1,
    exportedAt: new Date().toISOString(),
    dataScope: activeUserId ? "account" : "guest-device",
    data: {
      customers: Array.isArray(customers) ? customers : [],
      orders: getOrders(),
      monthlySettings: readStorage(MONTHLY_SETTINGS_KEY, {}),
      settings: readStorage(SETTINGS_KEY, {}),
      closingDay: getClosingDay(),
      productConditions: readStorage(PRODUCT_CONDITIONS_STORAGE_KEY, {})
    }
  };

  const filename = "ERINA-BUSINESS-backup-" + getBackupFileTimestamp() + ".json";
  downloadErinaFile(filename, JSON.stringify(backup, null, 2), "application/json;charset=utf-8");
  const message = document.getElementById("backup-message");
  if (message) message.textContent = "✅ 全データのバックアップを保存しました。安全な場所に保管してください。";
}

function exportCustomersCsv() {
  const orders = getOrders();
  const rows = [["氏名", "会員番号", "ランク", "電話番号", "住所", "購入回数", "累計個数", "累計金額", "累計ポイント", "最終購入日"]];

  customers.forEach(customer => {
    const summary = getCustomerOrderSummary(customer.id, orders);
    rows.push([
      customer.name, customer.memberNumber, customer.rank, customer.phone, customer.address,
      summary.orderCount, summary.itemCount, summary.totalPrice, summary.totalPoints.toFixed(2),
      formatCustomerOrderDate(summary.latestOrder)
    ]);
  });

  downloadCsvFile("ERINA-BUSINESS-customers-" + getBackupFileTimestamp() + ".csv", rows);
  const message = document.getElementById("backup-message");
  if (message) message.textContent = "✅ 顧客一覧のCSVを保存しました。";
}

function exportOrdersCsv() {
  const orders = getOrders().slice().sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
  const rows = [["注文日", "お客様名", "会員番号", "ランク", "商品名", "区分", "数量（集計対象外含む）", "単価", "金額", "単価ポイント", "獲得ポイント"]];

  orders.forEach(order => {
    const items = Array.isArray(order.items) ? order.items : [];
    if (items.length === 0) {
      rows.push([
        order.date, order.customerName, order.customerMemberNumber, order.rank, "", "集計対象外データなし",
        order.count || order.quantity || 0, "", Number(order.totalPrice || 0), "", Number(order.points || 0)
      ]);
      return;
    }

    items.forEach(item => {
      const quantity = Number(item.quantity || 0);
      const isPromo = isPromotionalProduct(item);
      rows.push([
        order.date, order.customerName, order.customerMemberNumber, order.rank, item.name,
        isPromo ? "販促品・個数/pt対象外" : "通常商品", quantity,
        Number(item.unitPrice || 0), Number(item.subtotal ?? Number(item.unitPrice || 0) * quantity),
        isPromo ? 0 : Number(item.unitPoints || 0),
        isPromo ? 0 : Number(item.subtotalPoints ?? Number(item.unitPoints || 0) * quantity)
      ]);
    });
  });

  downloadCsvFile("ERINA-BUSINESS-orders-" + getBackupFileTimestamp() + ".csv", rows);
  const message = document.getElementById("backup-message");
  if (message) message.textContent = "✅ 注文明細のCSVを保存しました。";
}

document.getElementById("export-json-backup")?.addEventListener("click", exportFullBackup);
document.getElementById("export-customer-csv")?.addEventListener("click", exportCustomersCsv);
document.getElementById("export-order-csv")?.addEventListener("click", exportOrdersCsv);

/* ========================================
   通知センター・リマインダー
======================================== */

function getReminderItems() {
  if (!Array.isArray(settings.reminders)) settings.reminders = [];
  return settings.reminders;
}

function saveReminderItems(items) {
  settings.reminders = Array.isArray(items) ? items : [];
  saveSettings();
  renderNotificationCenter();
}

function localDateKey(date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

function dateFromKey(value) {
  const parts = String(value || "").split("-").map(Number);
  if (parts.length !== 3 || parts.some(part => !Number.isFinite(part))) return null;
  const date = new Date(parts[0], parts[1] - 1, parts[2]);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatReminderDate(dateKey) {
  const date = dateFromKey(dateKey);
  return date ? formatDate(date) : String(dateKey || "日付未設定");
}

function getReportReminderItems() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const dismissed = Array.isArray(settings.dismissedReportReminders) ? settings.dismissedReportReminders : [];
  const currentMonth = getTodayMonth();
  const monthKeys = [currentMonth, addMonthsToKey(currentMonth, 1)];
  const items = [];

  monthKeys.forEach(monthKey => {
    const data = getMonthSettings(monthKey);
    const reports = Array.isArray(data.reports) ? data.reports : [];
    const dates = getReportDates(monthKey, reports, getValidMonthClosingDay(data));

    dates.forEach((date, index) => {
      if (!date || !reports[index] || !Number.isInteger(Number(reports[index].date))) return;
      const dateKey = localDateKey(date);
      const dayDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
      const daysAway = Math.round((dayDate.getTime() - today.getTime()) / 86400000);
      if (daysAway < -7 || daysAway > 45) return;
      const id = "report-" + monthKey + "-" + (index + 1) + "-" + dateKey;
      if (dismissed.includes(id)) return;
      items.push({
        id,
        kind: "report",
        title: monthKey.replace("-", "年") + "月度・第" + (index + 1) + "回の集計日",
        note: reports[index].goal === "" || reports[index].goal == null ? "集計予定日です。" : "累計目標 " + reports[index].goal + "個",
        date: dateKey,
        time: "09:00"
      });
    });
  });

  return items;
}

function getAllNotificationItems() {
  const reminders = getReminderItems()
    .filter(item => item && !item.completed)
    .map(item => ({ ...item, kind: "reminder" }));
  return reminders.concat(getReportReminderItems()).sort((a, b) => {
    const aTime = new Date((a.date || "9999-12-31") + "T" + (a.time || "09:00") + ":00").getTime();
    const bTime = new Date((b.date || "9999-12-31") + "T" + (b.time || "09:00") + ":00").getTime();
    return aTime - bTime;
  });
}

function getReminderDateStatus(dateKey) {
  const date = dateFromKey(dateKey);
  if (!date) return "日付未設定";
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  date.setHours(0, 0, 0, 0);
  const days = Math.round((date.getTime() - today.getTime()) / 86400000);
  if (days < 0) return "期限超過";
  if (days === 0) return "今日";
  if (days === 1) return "明日";
  return "あと" + days + "日";
}

function updateNotificationBadge() {
  const button = document.getElementById("notification-button");
  if (!button) return;
  const items = getAllNotificationItems();
  const today = new Date();
  today.setHours(23, 59, 59, 999);
  const soonCount = items.filter(item => {
    const due = new Date((item.date || "") + "T" + (item.time || "09:00") + ":00");
    return !Number.isNaN(due.getTime()) && due.getTime() <= today.getTime() + 2 * 86400000;
  }).length;
  let badge = button.querySelector(".notification-count");
  if (!badge) {
    badge = document.createElement("span");
    badge.className = "notification-count";
    button.appendChild(badge);
  }
  badge.textContent = soonCount > 99 ? "99+" : String(soonCount);
  badge.hidden = soonCount === 0;
  button.setAttribute("aria-label", soonCount ? "通知 " + soonCount + "件" : "通知");
  button.setAttribute("aria-expanded", String(!document.getElementById("notification-panel")?.hidden));
}

function populateReminderCustomerOptions() {
  const select = document.getElementById("reminder-customer");
  if (!select) return;
  const previous = select.value;
  select.replaceChildren();
  const generalOption = document.createElement("option");
  generalOption.value = "";
  generalOption.textContent = "顧客を指定しない";
  select.appendChild(generalOption);
  customers.slice().sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "ja")).forEach(customer => {
    const option = document.createElement("option");
    option.value = customer.id;
    option.textContent = customer.name + (customer.memberNumber ? "（" + customer.memberNumber + "）" : "");
    select.appendChild(option);
  });
  if ([...select.options].some(option => option.value === previous)) select.value = previous;
}

function createNotificationItem(item, container) {
  const card = document.createElement("article");
  card.className = "notification-item" + (item.kind === "report" ? " notification-item-report" : "");
  const heading = document.createElement("div");
  heading.className = "notification-item-heading";
  const title = document.createElement("strong");
  title.textContent = item.title || "リマインダー";
  const status = document.createElement("span");
  status.className = "notification-status";
  status.textContent = getReminderDateStatus(item.date);
  heading.append(title, status);
  const details = document.createElement("p");
  const customerName = item.customerName ? item.customerName + " ・ " : "";
  details.textContent = customerName + formatReminderDate(item.date) + " " + (item.time || "09:00");
  card.append(heading, details);
  if (item.note) {
    const note = document.createElement("p");
    note.className = "notification-note";
    note.textContent = item.note;
    card.appendChild(note);
  }
  const actions = document.createElement("div");
  actions.className = "notification-item-actions";
  const action = document.createElement("button");
  action.type = "button";
  action.textContent = item.kind === "report" ? "確認済みにする" : "完了にする";
  action.addEventListener("click", () => {
    if (item.kind === "report") {
      const dismissed = Array.isArray(settings.dismissedReportReminders) ? settings.dismissedReportReminders.slice() : [];
      if (!dismissed.includes(item.id)) dismissed.push(item.id);
      settings.dismissedReportReminders = dismissed.slice(-180);
      saveSettings();
    } else {
      const reminders = getReminderItems().map(reminder => reminder.id === item.id ? { ...reminder, completed: true, completedAt: new Date().toISOString() } : reminder);
      saveReminderItems(reminders);
    }
    renderNotificationCenter();
  });
  actions.appendChild(action);
  if (item.kind === "reminder") {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "notification-delete-button";
    remove.textContent = "削除";
    remove.addEventListener("click", () => {
      if (!confirm("このリマインダーを削除しますか？")) return;
      saveReminderItems(getReminderItems().filter(reminder => reminder.id !== item.id));
    });
    actions.appendChild(remove);
  }
  card.appendChild(actions);
  container.appendChild(card);
}

function renderNotificationCenter() {
  const list = document.getElementById("notification-list");
  if (!list) return;
  populateReminderCustomerOptions();
  list.replaceChildren();
  const items = getAllNotificationItems();
  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "notification-empty";
    empty.textContent = "予定されている通知はありません。購入後の連絡予定を登録できます。";
    list.appendChild(empty);
  } else {
    items.forEach(item => createNotificationItem(item, list));
  }

  const completed = getReminderItems().filter(item => item && item.completed).sort((a, b) => String(b.completedAt || "").localeCompare(String(a.completedAt || "")));
  if (completed.length) {
    const completedHeading = document.createElement("h4");
    completedHeading.className = "notification-completed-heading";
    completedHeading.textContent = "完了済み（" + completed.length + "件）";
    list.appendChild(completedHeading);
    completed.slice(0, 10).forEach(item => {
      const line = document.createElement("p");
      line.className = "notification-completed-item";
      line.textContent = "✓ " + (item.title || "リマインダー") + " ・ " + formatReminderDate(item.date);
      list.appendChild(line);
    });
  }
  updateNotificationBadge();
}

function openNotificationPanel(open) {
  const panel = document.getElementById("notification-panel");
  const button = document.getElementById("notification-button");
  if (!panel) return;
  panel.hidden = typeof open === "boolean" ? !open : !panel.hidden;
  if (!panel.hidden) renderNotificationCenter();
  if (button) button.setAttribute("aria-expanded", String(!panel.hidden));
}

function saveNewReminder(event) {
  event.preventDefault();
  const titleInput = document.getElementById("reminder-title");
  const customerSelect = document.getElementById("reminder-customer");
  const dateInput = document.getElementById("reminder-date");
  const timeInput = document.getElementById("reminder-time");
  const noteInput = document.getElementById("reminder-note");
  const title = titleInput?.value.trim() || "";
  const date = dateInput?.value || "";
  const time = timeInput?.value || "09:00";
  if (!title || !date) {
    alert("タイトルと予定日を入力してください。");
    return;
  }
  const customer = customers.find(item => String(item.id) === String(customerSelect?.value || ""));
  const reminder = {
    id: createRecordId(),
    title,
    customerId: customer?.id || "",
    customerName: customer?.name || "",
    date,
    time,
    note: noteInput?.value.trim() || "",
    completed: false,
    createdAt: new Date().toISOString()
  };
  saveReminderItems(getReminderItems().concat(reminder));
  if (titleInput) titleInput.value = "購入後のフォロー連絡";
  if (noteInput) noteInput.value = "";
  const message = document.getElementById("reminder-save-message");
  if (message) message.textContent = "✅ リマインダーを保存しました。";
  renderNotificationCenter();
  checkScheduledBrowserNotifications();
}

function browserNotificationSentKey() {
  return "erinaBrowserNotificationsSent::" + (activeUserId || "guest");
}

function getSentBrowserNotificationIds() {
  try {
    const parsed = JSON.parse(localStorage.getItem(browserNotificationSentKey()) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    return [];
  }
}

function checkScheduledBrowserNotifications() {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const enabledKey = "erinaBrowserNotificationsEnabled::" + (activeUserId || "guest");
  if (localStorage.getItem(enabledKey) !== "yes") return;
  const now = Date.now();
  const sentIds = getSentBrowserNotificationIds();
  let changed = false;
  getAllNotificationItems().forEach(item => {
    const due = new Date((item.date || "") + "T" + (item.time || "09:00") + ":00").getTime();
    if (!Number.isFinite(due) || due > now || due < now - 24 * 60 * 60 * 1000 || sentIds.includes(item.id)) return;
    const body = (item.customerName ? item.customerName + " ・ " : "") + formatReminderDate(item.date) + " " + (item.time || "09:00");
    try {
      new Notification(item.title || "ERINA BUSINESS リマインダー", { body, tag: item.id });
      sentIds.push(item.id);
      changed = true;
    } catch (error) {
      console.warn("ブラウザ通知を表示できませんでした。", error);
    }
  });
  if (changed) {
    try { localStorage.setItem(browserNotificationSentKey(), JSON.stringify(sentIds.slice(-200))); } catch (error) {}
  }
}

async function enableBrowserNotifications() {
  const message = document.getElementById("browser-notification-message");
  if (typeof Notification === "undefined") {
    if (message) message.textContent = "このブラウザでは通知に対応していません。アプリ内の通知一覧は利用できます。";
    return;
  }
  try {
    const permission = await Notification.requestPermission();
    if (permission === "granted") {
      const enabledKey = "erinaBrowserNotificationsEnabled::" + (activeUserId || "guest");
      localStorage.setItem(enabledKey, "yes");
      if (message) message.textContent = "✅ ブラウザ通知を有効にしました。アプリを開いている間、予定時刻に通知します。";
      checkScheduledBrowserNotifications();
    } else if (permission === "denied") {
      if (message) message.textContent = "通知が許可されていません。端末・ブラウザの設定からERINA BUSINESSの通知を許可してください。";
    } else {
      if (message) message.textContent = "通知はまだ有効になっていません。";
    }
  } catch (error) {
    if (message) message.textContent = "通知設定を開けませんでした。ブラウザの設定を確認してください。";
  }
}

function setupNotificationCenter() {
  const form = document.getElementById("reminder-form");
  const dateInput = document.getElementById("reminder-date");
  const timeInput = document.getElementById("reminder-time");
  if (dateInput && !dateInput.value) dateInput.value = localDateKey(new Date());
  if (timeInput && !timeInput.value) timeInput.value = "09:00";
  form?.addEventListener("submit", saveNewReminder);
  document.getElementById("notification-button")?.addEventListener("click", () => openNotificationPanel());
  document.getElementById("notification-close")?.addEventListener("click", () => openNotificationPanel(false));
  document.getElementById("enable-browser-notifications")?.addEventListener("click", enableBrowserNotifications);
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") openNotificationPanel(false);
  });
  window.addEventListener("focus", () => { checkScheduledBrowserNotifications(); renderNotificationCenter(); });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      checkScheduledBrowserNotifications();
      renderNotificationCenter();
    }
  });
  window.setInterval(() => {
    checkScheduledBrowserNotifications();
    if (!document.getElementById("notification-panel")?.hidden) renderNotificationCenter();
  }, 60 * 1000);
  renderNotificationCenter();
  checkScheduledBrowserNotifications();
}



/* ========================================
   19. 初期化
======================================== */

function initializeApp() {
  applyTheme(settings.theme);
  applyFontSize(settings.font);

  loadCustomers();
  renderCustomers();

  selectedMonth = getTodayMonth();

  const monthInput = document.getElementById("setting-month");

  if (monthInput && !monthInput.value) {
    monthInput.value = selectedMonth;
  }

  loadMonthlySettings();

  renderHome();
  renderMonthlyPage();

  changePage("home");

  setupNotificationCenter();
  console.log("ERINA BUSINESS APP 起動完了");
}

initializeApp();

/* =====================================
   ERINA 商品マスター自動連携
===================================== */

const PRODUCT_API_URL =
  "https://erina-zoom.tomoya19980427goku.workers.dev/api/products";

let erinaProducts = [];

// 商品カテゴリー：既存の登録値を優先し、未設定の商品のみ名前から自動分類
function inferProductCategory(product) {
  if (isPromotionalProduct(product)) return "販促品";

  const source = [
    product.category, product.type, product.kind, product.product_type,
    product.productType, product.name
  ].map(value => String(value || "").toLowerCase()).join(" ")
    .replace(/[\\s　・･_-]/g, "");

  const skincareKeywords = ["スキンケア","化粧品","フェーシャル","フェイシャル","スクラブ","ウォッシュ","トーナー","フレッシュナー","モイスチャ","ナイトクリーム","jオイル","クレンジング","ローション","セラム","美容液","フェイス","クリーム","化粧","オイル","パック","ボディ","ハンド","フット","シャンプー","コンディショナー","ボディソープ","バス","入浴","デオドラント"];
  const healthKeywords = ["ヘルスケア","健康食品","サプリ","カプセル","タブレット","ビタミン","ミネラル","オメガ","高麗人参","プロテイン","コラーゲン","栄養","酵素","ジュース","ドリンク","飲料","コーヒー","ティー","お茶","茶","ウォーター","水"];
  const lifestyleKeywords = ["生活用品","日用品","洗剤","除菌","消臭","掃除","キッチン","洗濯","タオル","歯ブラシ","歯磨き"];

  if (skincareKeywords.some(keyword => source.includes(keyword))) return "スキンケア類";
  if (healthKeywords.some(keyword => source.includes(keyword))) return "ヘルスケア類";
  if (lifestyleKeywords.some(keyword => source.includes(keyword))) return "生活用品";

  const existing = String(product.category || "").trim();
  if (existing.includes("販促")) return "販促品";
  if (existing.includes("スキン") || existing.includes("ボディ")) return "スキンケア類";
  if (existing.includes("健康") || existing.includes("飲料") || existing.includes("ドリンク")) return "ヘルスケア類";
  return "生活用品";
}

function populateProductCategoryFilter() {
  const filter = document.getElementById("product-category-filter");
  if (!filter) return;

  const selected = filter.value;
  const categoryOrder = ["スキンケア類","ヘルスケア類","生活用品","販促品"];
  const categories = [...new Set(
    erinaProducts.map(product => String(product.category || "").trim()).filter(Boolean)
  )].sort((a,b) => {
    const ai=categoryOrder.indexOf(a), bi=categoryOrder.indexOf(b);
    return (ai<0?999:ai)-(bi<0?999:bi) || a.localeCompare(b,"ja");
  });

  filter.replaceChildren();
  const allOption = document.createElement("option");
  allOption.value = "";
  allOption.textContent = "すべてのカテゴリー";
  filter.appendChild(allOption);

  categories.forEach(category => {
    const option = document.createElement("option");
    option.value = category;
    option.textContent = category;
    filter.appendChild(option);
  });

  if (categories.includes(selected)) filter.value = selected;
}


/* ========================================
   商品別価格・ポイント条件
======================================== */

function getEffectiveProduct(product) {
  if (!product) return product;
  const override = productConditions[String(product.id)];
  if (!override || !Array.isArray(override.prices)) return product;

  const mergedPrices = Array.isArray(product.prices)
    ? product.prices.map(price => ({ ...price }))
    : [];

  override.prices.forEach(overridePrice => {
    const index = mergedPrices.findIndex(price =>
      price.rank_name === overridePrice.rank_name
    );
    if (index >= 0) {
      mergedPrices[index] = { ...mergedPrices[index], ...overridePrice };
    } else {
      mergedPrices.push({ ...overridePrice });
    }
  });

  return { ...product, prices: mergedPrices };
}

function populateProductConditionProducts() {
  const select = document.getElementById("condition-product-select");
  if (!select) return;

  const currentValue = select.value;
  select.replaceChildren();

  if (!erinaProducts.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "商品一覧を読み込み中...";
    select.appendChild(option);
    return;
  }

  erinaProducts.forEach(product => {
    const option = document.createElement("option");
    option.value = String(product.id);
    option.textContent = product.name || "名称未設定の商品";
    select.appendChild(option);
  });

  if (erinaProducts.some(product => String(product.id) === currentValue)) {
    select.value = currentValue;
  }
}

function renderProductConditionEditor() {
  const select = document.getElementById("condition-product-select");
  const container = document.getElementById("product-condition-editor");
  const message = document.getElementById("product-condition-message");
  if (!select || !container) return;

  const product = erinaProducts.find(item => String(item.id) === select.value);
  container.replaceChildren();

  if (!product) {
    container.textContent = "商品一覧を読み込むと、ここで価格・ポイントを編集できます。";
    return;
  }

  const effectiveProduct = getEffectiveProduct(product);
  let prices = Array.isArray(effectiveProduct.prices)
    ? effectiveProduct.prices.map(price => ({ ...price }))
    : [];

  if (!prices.length) {
    prices = ["アンバー", "グリーン", "イエロー", "ホワイト"].map(rank => ({
      rank_name: rank,
      price: "",
      points: ""
    }));
  }

  const heading = document.createElement("p");
  heading.className = "condition-editor-product-name";
  heading.textContent = product.name || "選択中の商品";
  container.appendChild(heading);

  const hint = document.createElement("p");
  hint.className = "condition-editor-hint";
  hint.textContent = "ランクごとの販売価格とポイントを入力してください。空欄のランクは変更しません。";
  container.appendChild(hint);

  const header = document.createElement("div");
  header.className = "condition-price-row condition-price-header";
  ["ランク", "価格（円）", "ポイント（pt）"].forEach(label => {
    const cell = document.createElement("strong");
    cell.textContent = label;
    header.appendChild(cell);
  });
  container.appendChild(header);

  prices.forEach(price => {
    const row = document.createElement("div");
    row.className = "condition-price-row";
    row.dataset.rankName = String(price.rank_name || "");

    const rank = document.createElement("strong");
    rank.textContent = String(price.rank_name || "ランク未設定");

    const priceInput = document.createElement("input");
    priceInput.type = "number";
    priceInput.min = "0";
    priceInput.step = "1";
    priceInput.inputMode = "numeric";
    priceInput.placeholder = "価格";
    priceInput.value = price.price === "" || price.price == null ? "" : String(price.price);
    priceInput.setAttribute("aria-label", (price.rank_name || "ランク") + "の価格");
    priceInput.className = "condition-price-input";

    const pointsInput = document.createElement("input");
    pointsInput.type = "number";
    pointsInput.min = "0";
    pointsInput.step = "0.01";
    pointsInput.inputMode = "decimal";
    pointsInput.placeholder = "ポイント";
    pointsInput.value = price.points === "" || price.points == null ? "" : String(price.points);
    pointsInput.setAttribute("aria-label", (price.rank_name || "ランク") + "のポイント");
    pointsInput.className = "condition-points-input";

    row.append(rank, priceInput, pointsInput);
    container.appendChild(row);
  });

  if (message) message.textContent = "";
}

function saveProductConditions() {
  const select = document.getElementById("condition-product-select");
  const container = document.getElementById("product-condition-editor");
  const message = document.getElementById("product-condition-message");
  const product = erinaProducts.find(item => String(item.id) === select?.value);

  if (!product || !container) {
    if (message) message.textContent = "先に商品を選択してください。";
    return;
  }

  const prices = [];
  for (const row of container.querySelectorAll(".condition-price-row[data-rank-name]")) {
    const rankName = row.dataset.rankName;
    const priceValue = row.querySelector(".condition-price-input")?.value.trim() || "";
    const pointsValue = row.querySelector(".condition-points-input")?.value.trim() || "";

    if (priceValue === "" && pointsValue === "") continue;
    if (priceValue === "" || pointsValue === "") {
      if (message) message.textContent = rankName + "の価格とポイントを両方入力してください。";
      return;
    }

    const price = Number(priceValue);
    const points = Number(pointsValue);
    if (!Number.isFinite(price) || price < 0 || !Number.isFinite(points) || points < 0) {
      if (message) message.textContent = "価格とポイントは0以上の数値を入力してください。";
      return;
    }

    prices.push({ rank_name: rankName, price, points });
  }

  if (!prices.length) {
    if (message) message.textContent = "少なくとも1つのランクの価格・ポイントを入力してください。";
    return;
  }

  productConditions[String(product.id)] = {
    productId: product.id,
    productName: product.name || "",
    prices,
    updatedAt: new Date().toISOString()
  };

  writeStorage(PRODUCT_CONDITIONS_STORAGE_KEY, productConditions);
  renderProductConditionEditor();
  renderErinaProducts();

  if (message) {
    message.textContent = activeUserId
      ? "✅ このアカウント専用の条件を保存しました。クラウドへの保存状態はアカウント欄で確認できます。"
      : "✅ この端末に保存しました。アカウントにログインするとクラウド同期できます。";
  }
}

function resetProductConditions() {
  const select = document.getElementById("condition-product-select");
  const message = document.getElementById("product-condition-message");
  const product = erinaProducts.find(item => String(item.id) === select?.value);
  if (!product) return;

  if (!productConditions[String(product.id)]) {
    if (message) message.textContent = "この商品には個別設定がありません。";
    return;
  }

  if (!confirm(product.name + " の個別価格・ポイント設定を削除して、基本の商品マスターに戻しますか？")) {
    return;
  }

  delete productConditions[String(product.id)];
  writeStorage(PRODUCT_CONDITIONS_STORAGE_KEY, productConditions);
  renderProductConditionEditor();
  renderErinaProducts();
  if (message) message.textContent = "基本の商品マスターの価格・ポイントに戻しました。";
}

document.getElementById("condition-product-select")
  ?.addEventListener("change", renderProductConditionEditor);
document.getElementById("save-product-conditions")
  ?.addEventListener("click", saveProductConditions);
document.getElementById("reset-product-conditions")
  ?.addEventListener("click", resetProductConditions);

async function loadErinaProducts() {
  const productList = document.getElementById("product-list");
  const productCount = document.getElementById("product-count");

  if (!productList) return;

  productList.textContent = "商品情報を読み込んでいます…";

  try {
    const response = await fetch(
      `${PRODUCT_API_URL}?_=${Date.now()}`,
      { cache: "no-store" }
    );

    if (!response.ok) {
      throw new Error("商品情報の取得に失敗しました");
    }

    const data = await response.json();

    if (!data.success || !Array.isArray(data.products)) {
      throw new Error("商品データの形式が正しくありません");
    }

    erinaProducts = data.products.map(product => ({
      ...product,
      category: inferProductCategory(product)
    }));

    populateProductCategoryFilter();
    populateProductConditionProducts();
    renderProductConditionEditor();
    renderErinaProducts();

    if (productCount) {
      productCount.textContent =
        `${erinaProducts.length}商品`;
    }

    console.log("商品マスター更新完了", erinaProducts);

  } catch (error) {
    console.error("商品マスター取得エラー:", error);

    productList.textContent =
      "商品情報を取得できませんでした。ページを再読み込みしてください。";
  }
}

function getFavoriteProductIds() {
  if (!Array.isArray(settings.favoriteProductIds)) settings.favoriteProductIds = [];
  return settings.favoriteProductIds.map(String);
}

function toggleFavoriteProduct(productId) {
  const id = String(productId);
  const favorites = getFavoriteProductIds();
  settings.favoriteProductIds = favorites.includes(id)
    ? favorites.filter(value => value !== id)
    : favorites.concat(id);
  saveSettings();
  renderErinaProducts();
}

let showFavoritesOnly = false;

function addSelectedProductsToCart() {
  const selectedCards = [...document.querySelectorAll("#product-list .product-card")]
    .filter(card => card.querySelector(".bulk-product-select")?.checked);
  if (!selectedCards.length) {
    alert("まとめて追加する商品にチェックを入れてください。");
    return;
  }
  if (!getCustomerRankForOrder()) {
    alert("先にお客様を選択してください。");
    return;
  }

  let added = 0;
  const failed = [];
  selectedCards.forEach(card => {
    const productId = card.dataset.productId;
    const quantityInput = card.querySelector(".product-quantity input[type=number]");
    const quantity = Math.floor(Number(quantityInput?.value || 0));
    const product = erinaProducts.find(item => String(item.id) === String(productId));
    if (!product) return;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
      failed.push(product.name + "（個数を1〜999で入力）");
      return;
    }
    if (addProductToCart(productId, quantity, { silent: true })) {
      added += 1;
      const checkbox = card.querySelector(".bulk-product-select");
      if (checkbox) checkbox.checked = false;
      if (quantityInput) quantityInput.value = "1";
    } else {
      failed.push(product.name + "（価格未登録）");
    }
  });
  renderOrderCart();
  if (added) {
    const message = document.getElementById("order-message");
    if (message) message.textContent = "✅ " + added + "商品をまとめてカートに追加しました。";
  }
  if (failed.length) alert("追加できなかった商品があります。\n" + failed.join("\n"));
}

function populateOrderCopyOptions() {
  const select = document.getElementById("copy-order-select");
  const button = document.getElementById("copy-previous-order-button");
  if (!select) return;
  const previous = select.value;
  const customer = getCustomerRankForOrder();
  const customerId = String(customer?.id || "");
  const orders = getOrders()
    .filter(order => String(order.customerId || "") === customerId && Array.isArray(order.items) && order.items.length)
    .sort((a, b) => new Date(b.date || b.createdAt) - new Date(a.date || a.createdAt))
    .slice(0, 30);
  select.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = orders.length ? "コピーする過去の注文を選択" : "このお客様の注文履歴はありません";
  select.appendChild(placeholder);
  orders.forEach(order => {
    const option = document.createElement("option");
    option.value = String(order.id);
    const itemCount = order.items.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
    option.textContent = (order.date || "日付不明") + " ・ " + itemCount + "個 ・ " + Number(order.totalPrice || 0).toLocaleString("ja-JP") + "円";
    select.appendChild(option);
  });
  if (orders.some(order => String(order.id) === previous)) select.value = previous;
  if (button) button.disabled = !select.value;
}

function copyPreviousOrderToCart() {
  const select = document.getElementById("copy-order-select");
  const order = getOrders().find(item => String(item.id) === String(select?.value || ""));
  if (!order || !Array.isArray(order.items) || !order.items.length) {
    alert("コピーする注文を選択してください。");
    return;
  }
  if (orderCart.length && !confirm("現在のカートを置き換えて、選択した過去の注文を読み込みますか？")) return;
  const customer = getCustomerRankForOrder();
  if (!customer) {
    alert("先にお客様を選択してください。");
    return;
  }
  const copied = [];
  const unavailable = [];
  order.items.forEach(savedItem => {
    const product = erinaProducts.find(item => String(item.id) === String(savedItem.productId));
    const promo = isPromotionalProduct(product || savedItem);
    const priceData = product ? getProductPrice(getEffectiveProduct(product), customer.rank) : null;
    if (product && (!priceData || !Number.isFinite(priceData.price))) unavailable.push(savedItem.name);
    const useCurrentPrice = Boolean(product && priceData && Number.isFinite(priceData.price));
    copied.push({
      productId: savedItem.productId,
      productCode: product?.product_code || product?.productCode || product?.code || product?.item_code || product?.itemCode || product?.sku || savedItem.productCode || "",
      name: product?.name || savedItem.name || "商品",
      category: product?.category || savedItem.category || "",
      rank: customer.rank,
      unitPrice: useCurrentPrice ? priceData.price : Number(savedItem.unitPrice || 0),
      unitPoints: promo ? 0 : (useCurrentPrice ? Number(priceData.points || 0) : Number(savedItem.unitPoints || 0)),
      isPromotional: promo,
      quantity: Math.max(1, Math.min(999, Math.floor(Number(savedItem.quantity || 1))))
    });
  });
  orderCart = copied;
  renderOrderCart();
  const message = document.getElementById("order-message");
  if (message) message.textContent = "✅ 過去の注文をカートにコピーしました。商品マスターにある商品は現在価格を適用しています。";
  if (unavailable.length) alert("一部の商品は現在価格が見つからないため、前回の保存価格を引き継ぎました。\n" + unavailable.join("\n"));
}

document.getElementById("favorites-filter-toggle")?.addEventListener("click", () => {
  showFavoritesOnly = !showFavoritesOnly;
  const button = document.getElementById("favorites-filter-toggle");
  if (button) {
    button.classList.toggle("active", showFavoritesOnly);
    button.textContent = showFavoritesOnly ? "★ お気に入り表示中" : "☆ お気に入りだけ表示";
  }
  renderErinaProducts();
});

const ERINA_PRODUCT_DISPLAY_ORDER = {
  "スキンケア類": [
    "フェーシャルスクラブクリーム",
    "ジェントルウォッシュ",
    "トーナー＆フレッシュナー",
    "モイスチャライザー",
    "ナイトクリーム",
    "Jオイル",
    "エリナ ノビレチュラ ホワイトニングエッセンス",
    "GWSエッセンス",
    "スキンライトナークリーム",
    "サンスクリーンモイスチャライザー",
    "フェースコンディショニングパウダー",
    "ベータジンセン AOトーナー",
    "ベータジンセン AO デイクリーム",
    "RJトリートメントシャンプー"
  ],
  "ヘルスケア類": [
    "Aプロテインブレンド",
    "Bファイバーブレンド",
    "Cナチュラルエナジー",
    "ABCクイック",
    "プロポリス",
    "ローヤルゼリー",
    "ビーポラン",
    "エリナ ノビレチンプラス",
    "イムノバリア",
    "メガ オメガ3",
    "ジョイントジョイ",
    "NCM",
    "エリナ グリーン",
    "エリナ アイケア",
    "メガ カルシウム",
    "ロイテリナ チューワブル タブレット",
    "キトサンファイバードリンク",
    "ザ・ビューティーコラージュ ブルミエール",
    "エリナ 果菜",
    "エリナ高麗人参エキス",
    "レモン アロエ濃縮ジュース",
    "アップルピーチ アロエ濃縮ジュース",
    "クランベリー アロエ濃縮ジュース",
    "エリラックス"
  ],
  "生活用品": [
    "オールパーパスクリーナー",
    "P歯磨き（2本入り）",
    "ケリーナⅡ浄水器",
    "カーボリンⅡ（ケリーナⅡ用）",
    "カーボリン（ケリーナ用）",
    "セラリン"
  ],
  "販促品": [
    "スクラブサンプル（敏感肌用）",
    "エリナ泡立てネット",
    "パウダーケース（パフ付き）",
    "パウダーケース用パフ",
    "トーナー＆フレッシュナー用泡立てボトル（350mL）",
    "ポンプ 乳液用",
    "ポンプ ジェントルウォッシュ用",
    "ポンプ RJトリートメントシャンプー用",
    "ＡＢＣシェーカー",
    "Ａ詰替容器",
    "B詰替容器",
    "C詰替容器",
    "ABC用 スプーン",
    "詰替容器",
    "計量スプーン",
    "ポンプ オールパーパスクリーナー 本体用",
    "計量ボトル",
    "スプレー付き計量ボトル",
    "贈答箱（1個用）",
    "贈答箱（3個用）",
    "「豊かな人生を築くための13原則」フランク・E・アーティス著",
    "ビジネスバインダー",
    "デザイン紙袋",
    "紙袋（小）"
  ]
};

function normalizeProductOrderName(name) {
  return String(name || "").normalize("NFKC").replace(/[\\s　]/g, "").toLowerCase();
}

function getProductDisplayOrder(product) {
  const category = inferProductCategory(product);
  const names = ERINA_PRODUCT_DISPLAY_ORDER[category] || [];
  const target = normalizeProductOrderName(product.name);
  const index = names.findIndex(name => normalizeProductOrderName(name) === target);
  return index < 0 ? Number.MAX_SAFE_INTEGER : index;
}

function renderErinaProducts() {
  const productList = document.getElementById("product-list");
  const searchInput = document.getElementById("product-search");
  const categoryFilter = document.getElementById("product-category-filter");
  if (!productList) return;

  const keyword = searchInput?.value.trim().toLowerCase() || "";
  const selectedCategory = categoryFilter?.value || "";
  const customer = getCustomerRankForOrder();
  const selectedRank = customer?.rank || "おすすめ";
  const favorites = getFavoriteProductIds();
  const categoryOrder = ["スキンケア類","ヘルスケア類","生活用品","販促品"];
  const originalOrder = new Map(erinaProducts.map((product, index) => [String(product.id), index]));
  const filteredProducts = erinaProducts.filter(product => {
    const matchesKeyword = (product.name || "").toLowerCase().includes(keyword);
    const matchesCategory = !selectedCategory || inferProductCategory(product) === selectedCategory;
    const matchesFavorite = !showFavoritesOnly || favorites.includes(String(product.id));
    return matchesKeyword && matchesCategory && matchesFavorite;
  }).sort((a,b) => {
    const ai=categoryOrder.indexOf(inferProductCategory(a));
    const bi=categoryOrder.indexOf(inferProductCategory(b));
    return (ai<0?999:ai)-(bi<0?999:bi)
      || getProductDisplayOrder(a)-getProductDisplayOrder(b)
      || (originalOrder.get(String(a.id)) ?? 0)-(originalOrder.get(String(b.id)) ?? 0);
  });

  productList.replaceChildren();
  if (filteredProducts.length === 0) {
    productList.textContent = showFavoritesOnly ? "お気に入り商品がありません。商品カードの☆ボタンから登録できます。" : "該当する商品がありません。";
    return;
  }

  filteredProducts.forEach(product => {
    const card = document.createElement("div");
    card.className = "product-card";
    card.dataset.productId = String(product.id);

    if (product.image_url) {
      const image = document.createElement("img");
      image.src = product.image_url;
      image.alt = product.name || "商品画像";
      image.className = "product-image";
      image.loading = "lazy";
      image.onerror = () => image.remove();
      card.appendChild(image);
    }

    const name = document.createElement("h3");
    name.textContent = product.name;
    const favoriteButton = document.createElement("button");
    favoriteButton.type = "button";
    favoriteButton.className = "product-favorite-button";
    const isFavorite = favorites.includes(String(product.id));
    favoriteButton.textContent = isFavorite ? "★ お気に入り" : "☆ お気に入り";
    favoriteButton.setAttribute("aria-pressed", String(isFavorite));
    favoriteButton.addEventListener("click", () => toggleFavoriteProduct(product.id));

    const category = document.createElement("p");
    category.className = "product-category";
    category.textContent = inferProductCategory(product);

    const effectiveProduct = getEffectiveProduct(product);
    const selectedPrice = getProductPrice(effectiveProduct, selectedRank);
    const mainPrice = document.createElement("div");
    mainPrice.className = "product-price";
    if (selectedPrice) {
      mainPrice.textContent = selectedPrice.price.toLocaleString("ja-JP") + "円";
      const points = document.createElement("p");
      points.textContent = isPromotionalProduct(product) ? "販促品（個数・ポイント対象外）" : selectedPrice.points + "pt";
      mainPrice.appendChild(points);
    } else {
      mainPrice.textContent = "価格未登録";
    }

    const details = document.createElement("details");
    const detailSummary = document.createElement("summary");
    detailSummary.textContent = "他のランクの価格を見る";
    const priceList = document.createElement("div");
    if (Array.isArray(effectiveProduct.prices) && effectiveProduct.prices.length > 0) {
      effectiveProduct.prices.forEach(price => {
        const row = document.createElement("p");
        row.textContent = isPromotionalProduct(product)
          ? price.rank_name + "：" + Number(price.price).toLocaleString("ja-JP") + "円（販促品・個数/pt対象外）"
          : price.rank_name + "：" + Number(price.price).toLocaleString("ja-JP") + "円 / " + (price.points || 0) + "pt";
        priceList.appendChild(row);
      });
    } else {
      priceList.textContent = "価格設定がありません。";
    }
    details.append(detailSummary, priceList);
    card.append(name, favoriteButton, category, mainPrice, details);

    if (product.product_url) {
      const link = document.createElement("a");
      link.href = product.product_url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "商品詳細を見る";
      card.appendChild(link);
    }

    const quantityArea = document.createElement("div");
    quantityArea.className = "product-quantity";
    const bulkLabel = document.createElement("label");
    bulkLabel.className = "bulk-product-label";
    const bulkCheckbox = document.createElement("input");
    bulkCheckbox.type = "checkbox";
    bulkCheckbox.className = "bulk-product-select";
    bulkCheckbox.value = String(product.id);
    bulkCheckbox.setAttribute("aria-label", product.name + "をまとめて追加する");
    bulkLabel.append(bulkCheckbox, document.createTextNode("まとめて追加"));
    const quantityLabel = document.createElement("label");
    quantityLabel.textContent = "個数";
    const quantityInput = document.createElement("input");
    quantityInput.type = "number";
    quantityInput.min = "1";
    quantityInput.max = "999";
    quantityInput.value = "1";
    quantityInput.setAttribute("aria-label", product.name + "の個数");
    quantityArea.append(bulkLabel, quantityLabel, quantityInput);

    const addButton = document.createElement("button");
    addButton.type = "button";
    addButton.className = "add-to-cart-button";
    addButton.textContent = "＋ カートに追加";
    addButton.addEventListener("click", () => {
      const quantity = Math.floor(Number(quantityInput.value));
      if (!Number.isFinite(quantity) || quantity < 1 || quantity > 999) {
        alert("個数は1〜999の範囲で入力してください。");
        return;
      }
      if (addProductToCart(product.id, quantity)) quantityInput.value = "1";
    });
    card.append(quantityArea, addButton);
    productList.appendChild(card);
  });
}
// 商品検索
document.getElementById("product-search")
  ?.addEventListener("input", renderErinaProducts);

// カテゴリー絞り込み
document.getElementById("product-category-filter")
  ?.addEventListener("change", renderErinaProducts);

// 初回読み込み
loadErinaProducts();

// 5分ごとに最新の商品情報を確認
setInterval(loadErinaProducts, 5 * 60 * 1000);

/* =====================================
   20. 注文入力機能
===================================== */

let orderCart = [];

function getCustomerRankForOrder() {
  const customerSelect = document.getElementById("order-customer");
  const rankSelect = document.getElementById("order-rank");

  const customerId = customerSelect?.value || "";
  const selectedRank = rankSelect?.value || "auto";

  // 顧客情報を取得
  let customer;

  if (customerId) {
    customer = customers.find(item => item.id === customerId);

    if (!customer) return null;
  }

  // 顧客の登録ランク
  const registeredRank = customer?.rank || "おすすめ";

  // 今回の注文に適用するランク
  const effectiveRank =
    selectedRank === "auto"
      ? registeredRank
      : selectedRank;

  return {
  id: customer?.id || "",
  name: customer?.name || "一般購入",
  memberNumber: customer?.memberNumber || "",
  referrerCustomerId: customer?.referrerCustomerId || "",
  referrerName: customer?.referrerName || "",
  referrerMemberNumber: customer?.referrerMemberNumber || "",
  rank: effectiveRank,
  registeredRank: registeredRank
};
}

function isPromotionalProduct(product) {
  if (!product || typeof product !== "object") return false;

  const explicitFlags = [
    product.isPromotional,
    product.is_promotional,
    product.isPromotion,
    product.is_promotion,
    product.isPromo,
    product.is_promo
  ];
  if (explicitFlags.some(value =>
    value === true || value === 1 || ["true", "1", "yes"].includes(String(value || "").toLowerCase())
  )) return true;

  const labels = [
    product.category,
    product.type,
    product.kind,
    product.product_type,
    product.productType,
    product.name
  ];
  return labels.some(value => String(value || "").includes("販促"));
}

function getPromotionalProductPrice(product) {
  const prices = Array.isArray(product?.prices) ? product.prices : [];
  const validPrices = prices.filter(item => {
    if (!item || typeof item !== "object") return false;
    const value = item.price ?? item.unit_price ?? item.sales_price ?? item.amount;
    return value !== "" && value != null && Number.isFinite(Number(value)) && Number(value) >= 0;
  });

  const sharedPriceLabels = ["販促品", "販促", "共通", "共通価格", "通常", "一般", "一般購入", "おすすめ", "定価", "価格"];
  const sharedPrice = validPrices.find(item =>
    sharedPriceLabels.includes(String(item.rank_name || item.label || item.type || "").trim())
  );

  // 販促品は会員ランク別ではなく、登録済みの共通価格を使う。
  const selected = sharedPrice || validPrices[0];
  const directPrice = product.unit_price ?? product.sales_price ?? product.price ?? product.amount;
  const rawPrice = selected
    ? (selected.price ?? selected.unit_price ?? selected.sales_price ?? selected.amount)
    : directPrice;

  if (rawPrice === "" || rawPrice == null || !Number.isFinite(Number(rawPrice)) || Number(rawPrice) < 0) {
    return null;
  }

  return {
    price: Number(rawPrice),
    points: 0,
    isPromotional: true
  };
}

function getProductPrice(product, rank) {
  if (!product) return null;

  if (isPromotionalProduct(product)) {
    return getPromotionalProductPrice(product);
  }

  const prices = Array.isArray(product.prices) ? product.prices : [];

  // 一般購入はホワイト価格 + 1,000円（ポイントはホワイトと同じ）
  if (rank === "おすすめ" || rank === "一般購入") {
    const whitePrice = prices.find(item => item.rank_name === "ホワイト");
    if (!whitePrice) return null;

    return {
      price: Number(whitePrice.price) + 1000,
      points: Number(whitePrice.points || 0),
      isPromotional: false
    };
  }

  let targetRank = rank;

  // MIT Jr.・MIT・DM・RMはアンバー価格を使用
  if (["MIT Jr.", "MIT", "DM", "RM"].includes(rank)) {
    targetRank = "アンバー";
  }

  const price = prices.find(item => item.rank_name === targetRank);
  if (!price) return null;

  return {
    price: Number(price.price),
    points: Number(price.points || 0),
    isPromotional: false
  };
}


function renderOrderCustomerDetails() {
  const details=document.getElementById("order-customer-profile"),select=document.getElementById("order-customer");
  if(!details||!select)return;
  const customer=select.value?customers.find(item=>String(item.id)===String(select.value)):null;
  if(!customer){details.textContent="一般購入（会員登録なし）";return;}
  const self=String(customer.id)===String(activeUserId)?"（自己購入分）":"";
  details.textContent=["氏名："+(customer.name||"未登録")+self,"会員番号："+(customer.memberNumber||"未登録"),"ランク："+(customer.rank||"未設定")].join("　／　");
}

function renderOrderCustomerOptions() {
  const select = document.getElementById("order-customer");
  if (!select) return;

  const previousValue = select.value;

  select.replaceChildren();

  const generalOption = document.createElement("option");
  generalOption.value = "";
  generalOption.textContent = "一般購入（会員登録なし）";
  select.appendChild(generalOption);

  customers.forEach(customer => {
    const option = document.createElement("option");
    option.value = customer.id;
    option.textContent = `${customer.name}${customer.memberNumber ? " / " + customer.memberNumber : ""}（${customer.rank}）${String(customer.id) === String(activeUserId) ? "・自己購入分" : ""}`;
    select.appendChild(option);
  });

  if ([...select.options].some(option => option.value === previousValue)) {
    select.value = previousValue;
  } else if (activeUserId && [...select.options].some(option => option.value === activeUserId)) {
    select.value = activeUserId;
  }
  renderOrderCustomerDetails();
  populateOrderCopyOptions();
}

function addProductToCart(productId, quantity = 1, options = {}) {
  const product = erinaProducts.find(item => String(item.id) === String(productId));
  if (!product) return false;

  const customer = getCustomerRankForOrder();
  if (!customer) {
    if (!options.silent) alert("お客様を選び直してください。");
    return false;
  }

  const priceData = getProductPrice(getEffectiveProduct(product), customer.rank);
  if (!priceData || !Number.isFinite(priceData.price)) {
    if (!options.silent) alert(`${product.name} の${customer.rank}価格が登録されていません。`);
    return false;
  }

  const existing = orderCart.find(item => String(item.productId) === String(product.id));
  if (existing) {
    existing.quantity += quantity;
  } else {
    orderCart.push({
      productId: product.id,
      productCode: product.product_code || product.productCode || product.code || product.item_code || product.itemCode || product.sku || "",
      name: product.name,
      category: product.category || "",
      rank: customer.rank,
      unitPrice: priceData.price,
      unitPoints: priceData.isPromotional ? 0 : priceData.points,
      isPromotional: Boolean(priceData.isPromotional || isPromotionalProduct(product)),
      quantity
    });
  }

  renderOrderCart();
  return true;
}

function renderOrderCart() {
  const cart = document.getElementById("order-cart");
  if (!cart) return;

  cart.replaceChildren();

  if (orderCart.length === 0) {
    cart.textContent = "まだ商品が選択されていません。";
  }

  let totalCount = 0;
  let totalPrice = 0;
  let totalPoints = 0;

  orderCart.forEach((item, index) => {
    const row = document.createElement("div");
    row.className = "cart-item";

    const name = document.createElement("strong");
    name.textContent = item.name;

    const detail = document.createElement("p");
    const isPromo = isPromotionalProduct(item);
    detail.textContent = isPromo
      ? `${item.unitPrice.toLocaleString("ja-JP")}円 × ${item.quantity}個 / 個数・ポイント集計対象外`
      : `${item.unitPrice.toLocaleString("ja-JP")}円 / ${item.unitPoints}pt`;
    if (isPromo) row.classList.add("cart-item-promotional");

    const quantity = document.createElement("input");
    quantity.type = "number";
    quantity.min = "1";
    quantity.max = "999";
    quantity.value = item.quantity;
    quantity.setAttribute("aria-label", `${item.name}の個数`);

    quantity.addEventListener("change", () => {
      const value = Math.floor(Number(quantity.value));

      if (!Number.isFinite(value) || value < 1) {
        orderCart.splice(index, 1);
      } else {
        item.quantity = Math.min(value, 999);
      }

      renderOrderCart();
    });

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.textContent = "削除";
    removeButton.addEventListener("click", () => {
      orderCart.splice(index, 1);
      renderOrderCart();
    });

    row.append(name, detail, quantity, removeButton);
    cart.appendChild(row);

    if (!isPromo) {
      totalCount += item.quantity;
      totalPoints += item.unitPoints * item.quantity;
    }
    // 販促品の金額は注文合計に含めるが、個数・ポイントからは除外する。
    totalPrice += item.unitPrice * item.quantity;
  });

  document.getElementById("order-total-count").textContent =
    `${totalCount}個`;

  document.getElementById("order-total-price").textContent =
    `${totalPrice.toLocaleString("ja-JP")}円`;

  document.getElementById("order-total-points").textContent =
    `${totalPoints.toFixed(2)}pt`;
}

function saveNewOrder() {
  const customer = getCustomerRankForOrder();

  if (!customer) {
    alert("お客様を選択し直してください。");
    return;
  }

  if (orderCart.length === 0) {
    alert("商品をカートに追加してください。");
    return;
  }

  const dateInput = document.getElementById("order-date");
  const orderDate = dateInput.value;

  if (!orderDate) {
    alert("注文日を入力してください。");
    return;
  }

  const items = orderCart.map(item => {
    const isPromo = isPromotionalProduct(item);
    return {
      productId: item.productId,
      productCode: item.productCode || "",
      name: item.name,
      category: item.category || "",
      rank: customer.rank,
      unitPrice: item.unitPrice,
      unitPoints: isPromo ? 0 : item.unitPoints,
      isPromotional: isPromo,
      quantity: item.quantity,
      subtotal: item.unitPrice * item.quantity,
      subtotalPoints: isPromo ? 0 : item.unitPoints * item.quantity
    };
  });

  const count = items.reduce((sum, item) =>
    sum + (isPromotionalProduct(item) ? 0 : Number(item.quantity || 0)), 0);
  const totalPrice = items.reduce((sum, item) => sum + Number(item.subtotal || 0), 0);
  const points = items.reduce((sum, item) =>
    sum + (isPromotionalProduct(item) ? 0 : Number(item.subtotalPoints || 0)), 0);

  const order = {
  id: createRecordId(),
  date: orderDate,
  customerId: customer.id,
  customerName: customer.name,
  customerMemberNumber: customer.memberNumber || "",
  customerPhone: customers.find(item => String(item.id) === String(customer.id))?.phone || "",
  customerAddress: customers.find(item => String(item.id) === String(customer.id))?.address || "",
  referrerCustomerId: customer.referrerCustomerId || "",
  referrerName: customer.referrerName || "",
  referrerMemberNumber: customer.referrerMemberNumber || "",
  rank: customer.rank,
  items,
    count,
    quantity: count,
    totalPrice,
    points,
    createdAt: new Date().toISOString()
  };

  const orders = getOrders();
  orders.push(order);
  writeStorage(ORDER_STORAGE_KEY, orders);
  populateOrderCopyOptions();

  orderCart = [];
  renderOrderCart();

  const orderMessage = document.getElementById("order-message");
  if (orderMessage) {
    orderMessage.replaceChildren();
    const confirmation = document.createElement("span");
    confirmation.textContent = "✅ 注文を保存しました。";
    const pdfButton = document.createElement("button");
    pdfButton.type = "button";
    pdfButton.className = "application-form-pdf-button order-saved-pdf-button";
    pdfButton.textContent = "申込書PDFを保存";
    pdfButton.addEventListener("click", () => window.downloadERINAApplicationFormPDF?.(order.id));
    orderMessage.append(confirmation, pdfButton);
  }

  renderHome();
  renderMonthlyPage();
  if (isMemberProfileComplete()) refreshRMGroupDashboard();

  alert("注文を保存しました！");
}

function printDocument(title, subtitle) {
  const existing = document.getElementById("erina-print-root");
  if (existing) existing.remove();
  const root = document.createElement("main");
  root.id = "erina-print-root";
  root.className = "erina-print-root";
  const heading = document.createElement("h1");
  heading.textContent = title;
  root.appendChild(heading);
  if (subtitle) {
    const sub = document.createElement("p");
    sub.className = "print-subtitle";
    sub.textContent = subtitle;
    root.appendChild(sub);
  }
  const brand = document.createElement("p");
  brand.className = "print-brand";
  brand.textContent = "ERINA BUSINESS";
  root.appendChild(brand);
  document.body.appendChild(root);
  return root;
}

function appendPrintTable(root, headers, rows) {
  const wrapper = document.createElement("div");
  wrapper.className = "print-table-wrapper";
  const table = document.createElement("table");
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  headers.forEach(value => {
    const cell = document.createElement("th");
    cell.textContent = value;
    headRow.appendChild(cell);
  });
  thead.appendChild(headRow);
  table.appendChild(thead);
  const tbody = document.createElement("tbody");
  rows.forEach(rowValues => {
    const row = document.createElement("tr");
    rowValues.forEach(value => {
      const cell = document.createElement("td");
      cell.textContent = value == null ? "" : String(value);
      row.appendChild(cell);
    });
    tbody.appendChild(row);
  });
  table.appendChild(tbody);
  wrapper.appendChild(table);
  root.appendChild(wrapper);
}

function appendPrintInfo(root, label, value) {
  const line = document.createElement("p");
  line.className = "print-info-line";
  const strong = document.createElement("strong");
  strong.textContent = label + "：";
  const span = document.createElement("span");
  span.textContent = value == null ? "" : String(value);
  line.append(strong, span);
  root.appendChild(line);
}

function finishPrintDocument(root) {
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    root.remove();
  };
  window.addEventListener("afterprint", cleanup, { once: true });
  window.setTimeout(cleanup, 60000);
  window.print();
}

function printOrderReceipt(orderId) {
  const order = getOrders().find(item => String(item.id) === String(orderId));
  if (!order) { alert("注文が見つかりません。"); return; }
  const root = printDocument("注文明細", order.date || "日付未設定");
  appendPrintInfo(root, "お客様", order.customerName || "一般購入");
  if (order.customerMemberNumber) appendPrintInfo(root, "会員番号", order.customerMemberNumber);
  appendPrintInfo(root, "ランク", order.rank || "未設定");
  const rows = (Array.isArray(order.items) ? order.items : []).map(item => {
    const promo = isPromotionalProduct(item);
    const quantity = Number(item.quantity || 0);
    const unitPrice = Number(item.unitPrice || 0);
    const subtotal = Number(item.subtotal ?? unitPrice * quantity);
    return [item.name || "商品", promo ? "販促品（集計対象外）" : "通常商品", quantity + "個", unitPrice.toLocaleString("ja-JP") + "円", subtotal.toLocaleString("ja-JP") + "円"];
  });
  appendPrintTable(root, ["商品名", "区分", "数量", "単価", "金額"], rows);
  appendPrintInfo(root, "集計対象個数", Number(order.count || 0) + "個");
  appendPrintInfo(root, "獲得ポイント", Number(order.points || 0).toFixed(2) + "pt");
  appendPrintInfo(root, "注文合計金額", Number(order.totalPrice || 0).toLocaleString("ja-JP") + "円");
  finishPrintDocument(root);
}

function printMonthlyReport() {
  const data = getMonthSettings(selectedMonth);
  const closingDay = getValidMonthClosingDay(data);
  const range = getMonthDateRange(selectedMonth, closingDay);
  const orders = getOrders().filter(order => {
    const date = getOrderDate(order);
    return date && date >= range.start && date <= range.end;
  }).sort((a, b) => new Date(a.date || a.createdAt) - new Date(b.date || b.createdAt));
  const totals = getOrderTotals(selectedMonth, closingDay);
  const root = printDocument("月度実績レポート", formatMonthLabel(selectedMonth));
  appendPrintInfo(root, "対象期間", formatDate(range.start) + " ～ " + formatDate(range.end));
  appendPrintInfo(root, "販売個数", totals.count + "個 / 目標 " + Number(data.goalCount || 0) + "個");
  appendPrintInfo(root, "獲得ポイント（本人＋紹介ツリー）", totals.points.toFixed(2) + "pt / 目標 " + Number(data.goalPoints || 0) + "pt");
  if (isMemberProfileComplete()) appendPrintInfo(root, "注文明細について", "合計実績には紹介ツリー全員の購入分を含みます。下の注文明細は本人の注文分です。");
  appendPrintInfo(root, "注文金額合計", orders.reduce((sum, order) => sum + Number(order.totalPrice || 0), 0).toLocaleString("ja-JP") + "円");
  const reports = Array.isArray(data.reports) ? data.reports : [];
  const reportDates = getReportDates(selectedMonth, reports, closingDay);
  const reportRows = reports.slice(0, 6).map((report, index) => {
    const result = getReportTotals(selectedMonth, reportDates[index], closingDay);
    return ["第" + (index + 1) + "回", reportDates[index] ? formatDate(reportDates[index]) : "未設定", report.goal == null || report.goal === "" ? "未設定" : report.goal + "個", result.count + "個", result.points.toFixed(2) + "pt"];
  });
  appendPrintTable(root, ["集計回", "集計日", "累計目標", "実績個数", "実績pt"], reportRows);
  const orderRows = [];
  orders.forEach(order => {
    (Array.isArray(order.items) ? order.items : []).forEach(item => {
      const promo = isPromotionalProduct(item);
      const quantity = Number(item.quantity || 0);
      const subtotal = Number(item.subtotal ?? Number(item.unitPrice || 0) * quantity);
      orderRows.push([order.date || "", order.customerName || "一般購入", item.name || "商品", promo ? "販促品・集計対象外" : "通常商品", quantity + "個", subtotal.toLocaleString("ja-JP") + "円"]);
    });
  });
  const detailHeading = document.createElement("h2");
  detailHeading.textContent = "注文明細";
  root.appendChild(detailHeading);
  appendPrintTable(root, ["注文日", "お客様", "商品名", "区分", "数量", "金額"], orderRows);
  finishPrintDocument(root);
}

function setupOrderFeature() {
  const dateInput = document.getElementById("order-date");

  if (dateInput && !dateInput.value) {
    const today = new Date();
    const localDate = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, "0"),
      String(today.getDate()).padStart(2, "0")
    ].join("-");

    dateInput.value = localDate;
  }

  renderOrderCustomerOptions();
  renderOrderCart();
  renderOrderCustomerDetails();

  document.getElementById("order-customer")
  ?.addEventListener("change", () => {
    orderCart = [];
    renderOrderCart();
    populateOrderCopyOptions();
    renderOrderCustomerDetails();
    renderErinaProducts();
  });
  // 注文ランク変更時
document.getElementById("order-rank")
?.addEventListener("change", () => {
  orderCart = [];
  renderOrderCart();
  renderErinaProducts();
});

  document.getElementById("save-order-button")
    ?.addEventListener("click", saveNewOrder);

  document.getElementById("add-selected-products-button")
    ?.addEventListener("click", addSelectedProductsToCart);
  document.getElementById("copy-previous-order-button")
    ?.addEventListener("click", copyPreviousOrderToCart);
  document.getElementById("copy-order-select")
    ?.addEventListener("change", () => {
      const button = document.getElementById("copy-previous-order-button");
      if (button) button.disabled = !document.getElementById("copy-order-select")?.value;
    });

  populateOrderCopyOptions();
  renderErinaProducts();
}


// 顧客登録後も注文画面の選択肢を更新
const originalAddCustomer = addCustomer;

addCustomer = function() {
  originalAddCustomer();
  renderOrderCustomerOptions();
};

setupOrderFeature();
// ========================================
// ERINA BUSINESS - Supabase認証機能
// ========================================

async function setupSupabaseAuth() {
  const supabase = window.supabaseClient;

  if (!supabase) {
    console.error("Supabaseに接続できません。");
    return;
  }

  const emailInput = document.getElementById("auth-email");
  const passwordInput = document.getElementById("auth-password");
  const message = document.getElementById("auth-message");
  const authArea = document.getElementById("auth-area");
  const loggedInArea = document.getElementById("logged-in-area");
  const loggedInEmail = document.getElementById("logged-in-email");
  // 新しいIDがない古いHTMLでも、ヘッダー左側の表示を更新できるようにする。
  const headerAccountStatus =
    document.getElementById("header-account-status") ||
    document.querySelector(".header-actions > span:first-child");

  const showMessage = text => {
    if (message) message.textContent = text;
  };

  document.getElementById("save-member-profile-button")?.addEventListener("click", saveMyMemberProfile);
  document.getElementById("join-rm-group-button")?.addEventListener("click", joinRMGroupByCode);
  document.getElementById("leave-rm-group-button")?.addEventListener("click", leaveRMGroup);
  document.getElementById("rm-group-refresh-button")?.addEventListener("click", refreshRMGroupDashboard);
  document.getElementById("rm-group-month")?.addEventListener("change", refreshRMGroupDashboard);
  document.getElementById("group-page-month")?.addEventListener("change", () => refreshGroupPage().catch(error => { const status=document.getElementById("group-page-status"); if(status) status.textContent="読み込みエラー："+(error?.message||""); }));
  document.getElementById("member-code-copy-button")?.addEventListener("click", async () => {
    const code = memberProfile?.member_code || "";
    if (!code) return;
    try { await navigator.clipboard.writeText(code); showMessage("5桁コードをコピーしました。"); }
    catch (error) { showMessage("コピーできませんでした。コードを長押ししてコピーしてください。"); }
  });

  const updateAuthDisplay = user => {
    if (user) {
      authArea.hidden = true;
      loggedInArea.hidden = false;
      loggedInEmail.textContent = user.email || "";
      if (headerAccountStatus) {
        headerAccountStatus.textContent = user.email || "ログイン中";
        headerAccountStatus.title = user.email || "ログイン中";
      }
    } else {
      authArea.hidden = false;
      loggedInArea.hidden = true;
      loggedInEmail.textContent = "";
      if (headerAccountStatus) {
        headerAccountStatus.textContent = "ゲスト";
        headerAccountStatus.title = "ゲスト";
      }
    }
  };


  // ログイン中のパスワード変更（メール送信サービス不要）
  document.getElementById("change-account-password-button")
    ?.addEventListener("click", async () => {
      const newPasswordInput = document.getElementById("new-account-password");
      const confirmPasswordInput = document.getElementById("confirm-account-password");
      const newPassword = newPasswordInput?.value || "";
      const confirmPassword = confirmPasswordInput?.value || "";

      if (!activeUserId) {
        showMessage("パスワード変更にはログインが必要です。");
        return;
      }

      if (newPassword.length < 6) {
        showMessage("新しいパスワードは6文字以上にしてください。");
        return;
      }

      if (newPassword !== confirmPassword) {
        showMessage("新しいパスワードが一致しません。");
        return;
      }

      const button = document.getElementById("change-account-password-button");
      if (button) {
        button.disabled = true;
        button.textContent = "変更しています…";
      }

      const { error } = await supabase.auth.updateUser({ password: newPassword });

      if (button) {
        button.disabled = false;
        button.textContent = "パスワードを変更";
      }

      if (error) {
        showMessage("パスワードを変更できませんでした：" + error.message);
        return;
      }

      newPasswordInput.value = "";
      confirmPasswordInput.value = "";
      showMessage("✅ パスワードを変更しました。次回から新しいパスワードでログインできます。");
    });


  document.getElementById("login-button")
    ?.addEventListener("click", async () => {
      const email = emailInput.value.trim();
      const password = passwordInput.value;

      if (!email || !password) {
        showMessage("メールアドレスとパスワードを入力してください。");
        return;
      }

      showMessage("ログインしています…");
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });

      if (error) {
        showMessage("ログインできませんでした：" + error.message);
        return;
      }

      updateAuthDisplay(data.user);
      try {
        await activateUserSession(data.user);
        showMessage("ログインしました。アカウント専用データを読み込みました。");
      } catch (loadError) {
        showMessage("ログインはできましたが、クラウドデータを読み込めませんでした。管理画面の設定を確認してください。");
      }
    });

  document.getElementById("signup-button")
    ?.addEventListener("click", async () => {
      const email = emailInput.value.trim();
      const password = passwordInput.value;

      if (!email || !password) {
        showMessage("メールアドレスとパスワードを入力してください。");
        return;
      }

      if (password.length < 6) {
        showMessage("パスワードは6文字以上にしてください。");
        return;
      }

      showMessage("アカウントを登録しています…");
      const { data, error } = await supabase.auth.signUp({ email, password });

      if (error) {
        showMessage("登録できませんでした：" + error.message);
        return;
      }

      if (data.session && data.user) {
        updateAuthDisplay(data.user);
        try {
          await activateUserSession(data.user);
          showMessage("✅ アカウント登録と専用データの準備が完了しました。");
        } catch (loadError) {
          showMessage("アカウントは登録されましたが、データの準備に失敗しました。Supabaseのテーブル設定を確認してください。");
        }
      } else {
        showMessage("登録は受け付けられましたが、ログイン状態になりませんでした。SupabaseのConfirm email設定がOFFか確認してください。");
      }
    });

  // パスワードを忘れた場合は、メール送信サービスを使わない運用のため管理者へ連絡してください。

  document.getElementById("logout-button")
    ?.addEventListener("click", async () => {
      showMessage("保存中のデータを確認しています…");
      await cloudSyncQueue.catch(() => {});
      const { error } = await supabase.auth.signOut();

      if (error) {
        showMessage("ログアウトできませんでした：" + error.message);
        return;
      }

      deactivateUserSession();
      updateAuthDisplay(null);
      showMessage("ログアウトしました。アカウントデータは他のユーザーから分離されています。");
    });

  supabase.auth.onAuthStateChange((_event, session) => {
    // Supabaseの認証コールバック中にDB通信を直接行わない。
    setTimeout(async () => {
      if (session?.user) {
        updateAuthDisplay(session.user);
        try {
          await activateUserSession(session.user);
        } catch (error) {
          showMessage("クラウドデータを読み込めませんでした。");
        }
      } else if (activeUserId) {
        deactivateUserSession();
        updateAuthDisplay(null);
      }
    }, 0);
  });

  const { data, error } = await supabase.auth.getSession();
  if (error) {
    showMessage("ログイン状態を確認できませんでした。");
    return;
  }

  if (data.session?.user) {
    updateAuthDisplay(data.session.user);
    try {
      await activateUserSession(data.session.user);
    } catch (loadError) {
      showMessage("クラウドデータを読み込めませんでした。");
    }
  } else {
    updateAuthDisplay(null);
    deactivateUserSession();
  }
}

window.addEventListener("erina:network-status", event => {
  if (!activeUserId) return;

  if (event.detail?.online === false && cloudDataReady) {
    cloudDataReady = false;
    isOfflineUserSession = true;
    setCloudSyncStatus(
      "⚠️ オフライン中：前回同期したデータで利用中です。変更は端末内のみで、クラウドには保存されません。",
      true
    );
  } else if (event.detail?.online === true && isOfflineUserSession) {
    setCloudSyncStatus("通信が復帰しました。オフライン中の変更を確認して自動同期します…");
    syncOfflineChangesForCurrentUser();
  }
});

document.addEventListener("visibilitychange", () => {
  if (
    document.visibilityState === "visible" &&
    navigator.onLine &&
    activeUserId &&
    isOfflineUserSession
  ) {
    syncOfflineChangesForCurrentUser();
  }
});

window.setInterval(() => {
  if (navigator.onLine && activeUserId && isOfflineUserSession) {
    syncOfflineChangesForCurrentUser();
  }
}, 15000);

window.setInterval(() => {
  if (navigator.onLine && activeUserId && cloudDataReady && isMemberProfileComplete() && document.visibilityState === "visible") refreshRMGroupDashboard();
}, 60000);

window.ERINA_APPLICATION_FORM_API = {
  getOrder: id => getOrders().find(order => String(order.id) === String(id)),
  getOrders,
  getCustomers: () => customers,
  getProducts: () => erinaProducts,
  getSettings: () => settings,
  saveSettings,
  isPromotionalProduct
};

setupSupabaseAuth();
