const adminApi = "/api/admin";
const loginView = document.getElementById("loginView");
const adminApp = document.getElementById("adminApp");
const loginFeedback = document.getElementById("loginFeedback");
const adminNotice = document.getElementById("adminNotice");
const accountSearch = document.getElementById("accountSearch");
const bookingFilter = document.getElementById("bookingFilter");
let accountSearchTimer;

async function requestAdminApi(route, options = {}) {
  let response;
  try {
    response = await fetch(`${adminApi}${route}`, {
      credentials: "same-origin",
      ...options,
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...options.headers
      }
    });
  } catch {
    throw new Error("Unable to reach the server. Check your connection and try again.");
  }

  let result;
  try {
    result = await response.json();
  } catch {
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) {
      throw new Error(`Admin API returned HTTP ${response.status}. Open http://localhost:5000/admin.html using the Node server, not Live Server.`);
    }
    throw new Error(`The server returned invalid JSON (HTTP ${response.status}). Please try again.`);
  }
  if (!response.ok) {
    const error = new Error(result.message || "The request could not be completed.");
    error.status = response.status;
    throw error;
  }
  return result;
}

function showLogin(message = "") {
  adminApp.hidden = true;
  loginView.hidden = false;
  loginFeedback.textContent = message;
  loginFeedback.hidden = !message;
  document.getElementById("adminPasswordInput").value = "";
}

function showAdmin(email) {
  loginView.hidden = true;
  adminApp.hidden = false;
  document.getElementById("adminIdentity").textContent = email;
}

function setNotice(text, isError = false) {
  adminNotice.textContent = text;
  adminNotice.classList.toggle("is-error", isError);
  adminNotice.hidden = !text;
}

function reportError(error) {
  if (error.status === 401) {
    showLogin("Your admin session expired. Please sign in again.");
    return;
  }
  setNotice(error.message, true);
}

function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? String(value)
    : date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function formatBookingDate(dateValue, timeValue) {
  const date = new Date(`${dateValue}T${timeValue}:00`);
  if (Number.isNaN(date.getTime())) return `${dateValue || "—"} ${timeValue || ""}`.trim();
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  });
}

function addCell(row, content, className = "") {
  const cell = document.createElement("td");
  if (className) cell.className = className;
  if (content instanceof Node) cell.append(content);
  else cell.textContent = String(content ?? "—");
  row.append(cell);
  return cell;
}

function addTextStack(cell, primary, secondary = "") {
  const main = document.createElement("span");
  main.className = "cell-primary";
  main.textContent = primary || "—";
  cell.append(main);
  if (secondary) {
    const sub = document.createElement("span");
    sub.className = "cell-secondary";
    sub.textContent = secondary;
    cell.append(sub);
  }
}

function createStatusPill(status) {
  const pill = document.createElement("span");
  const validStatuses = ["Pending", "Confirmed", "Cancelled", "Completed"];
  pill.className = "status-pill";
  if (validStatuses.includes(status)) pill.classList.add(status.toLowerCase());
  pill.textContent = status || "Unknown";
  return pill;
}

function setEmptyRow(tableBody, columnCount, message) {
  const row = document.createElement("tr");
  const cell = document.createElement("td");
  cell.className = "table-empty";
  cell.colSpan = columnCount;
  cell.textContent = message;
  row.append(cell);
  tableBody.replaceChildren(row);
}

function renderRecentBookings(bookings) {
  const tableBody = document.getElementById("recentBookingsTable");
  if (!bookings.length) {
    setEmptyRow(tableBody, 4, "No bookings have been submitted yet.");
    return;
  }

  tableBody.replaceChildren();
  for (const booking of bookings) {
    const row = document.createElement("tr");
    const activityCell = addCell(row, "");
    addTextStack(activityCell, booking.activity, booking.location);
    const customerCell = addCell(row, "");
    addTextStack(customerCell, booking.customerName, booking.customerEmail);
    addCell(row, formatBookingDate(booking.date, booking.time));
    addCell(row, createStatusPill(booking.status));
    tableBody.append(row);
  }
}

async function loadOverview() {
  const result = await requestAdminApi("/overview");
  document.getElementById("accountMetric").textContent = String(result.counts.accounts);
  document.getElementById("bookingMetric").textContent = String(result.counts.bookings);
  document.getElementById("pendingMetric").textContent = String(result.counts.pending);
  document.getElementById("confirmedMetric").textContent = String(result.counts.confirmed);
  renderRecentBookings(result.recentBookings);
}

async function loadAccounts() {
  const query = new URLSearchParams({ q: accountSearch.value.trim() });
  const result = await requestAdminApi(`/accounts?${query}`);
  const tableBody = document.getElementById("accountsTable");
  document.getElementById("accountResultCount").textContent = `${result.accounts.length} shown`;
  if (!result.accounts.length) {
    setEmptyRow(tableBody, 5, "No accounts match your search.");
    return;
  }

  tableBody.replaceChildren();
  for (const account of result.accounts) {
    const row = document.createElement("tr");
    const memberCell = addCell(row, "");
    addTextStack(memberCell, account.name, account.phoneVerified ? "Phone verified" : "");
    addCell(row, account.email || "—");
    addCell(row, account.phone || "—");
    addCell(row, account.bookingCount);
    addCell(row, formatDate(account.createdAt));
    tableBody.append(row);
  }
}

function createStatusForm(booking) {
  const form = document.createElement("form");
  form.className = "status-form";
  form.dataset.bookingId = booking.id;

  const select = document.createElement("select");
  select.name = "status";
  select.setAttribute("aria-label", `Update status for ${booking.activity}`);
  for (const status of ["Pending", "Confirmed", "Cancelled", "Completed"]) {
    const option = document.createElement("option");
    option.value = status;
    option.textContent = status;
    option.selected = status === booking.status;
    select.append(option);
  }

  const button = document.createElement("button");
  button.type = "submit";
  button.textContent = "Save";
  form.append(select, button);
  return form;
}

async function loadBookings() {
  const query = bookingFilter.value
    ? `?${new URLSearchParams({ status: bookingFilter.value })}`
    : "";
  const result = await requestAdminApi(`/bookings${query}`);
  const tableBody = document.getElementById("bookingsTable");
  document.getElementById("bookingResultCount").textContent = `${result.bookings.length} shown`;
  if (!result.bookings.length) {
    setEmptyRow(tableBody, 6, "No bookings match this filter.");
    return;
  }

  tableBody.replaceChildren();
  for (const booking of result.bookings) {
    const row = document.createElement("tr");
    const planCell = addCell(row, "");
    addTextStack(planCell, booking.activity, booking.location);
    const customerCell = addCell(row, "");
    addTextStack(customerCell, booking.customerName, booking.customerEmail || booking.customerPhone);
    addCell(row, formatBookingDate(booking.date, booking.time));
    addCell(row, booking.notes || "—");
    addCell(row, createStatusPill(booking.status));
    addCell(row, createStatusForm(booking));
    tableBody.append(row);
  }
}

async function loadAdminData() {
  setNotice("");
  const results = await Promise.allSettled([loadOverview(), loadAccounts(), loadBookings()]);
  const failedResult = results.find(result => result.status === "rejected");
  if (failedResult) reportError(failedResult.reason);
}

document.getElementById("adminLoginForm").addEventListener("submit", async event => {
  event.preventDefault();
  const button = document.getElementById("loginButton");
  button.disabled = true;
  loginFeedback.hidden = true;
  const formData = new FormData(event.currentTarget);
  try {
    const result = await requestAdminApi("/login", {
      method: "POST",
      body: JSON.stringify({
        email: formData.get("email"),
        password: formData.get("password")
      })
    });
    showAdmin(result.email);
    await loadAdminData();
  } catch (error) {
    loginFeedback.textContent = error.message;
    loginFeedback.hidden = false;
  } finally {
    button.disabled = false;
  }
});

document.querySelectorAll("[data-section]").forEach(button => {
  button.addEventListener("click", () => {
    const section = button.dataset.section;
    const titles = { overview: "Overview", accounts: "Accounts", bookings: "Bookings" };
    document.getElementById("sectionTitle").textContent = titles[section];
    document.querySelectorAll(".admin-section").forEach(panel => {
      panel.hidden = panel.id !== `${section}Section`;
    });
    document.querySelectorAll(".admin-nav-link").forEach(link => {
      const active = link.dataset.section === section;
      link.classList.toggle("active", active);
      if (active) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
  });
});

document.getElementById("refreshOverview").addEventListener("click", () => {
  loadOverview().catch(reportError);
});

accountSearch.addEventListener("input", () => {
  window.clearTimeout(accountSearchTimer);
  accountSearchTimer = window.setTimeout(() => loadAccounts().catch(reportError), 250);
});

bookingFilter.addEventListener("change", () => loadBookings().catch(reportError));

document.getElementById("bookingsTable").addEventListener("submit", async event => {
  if (!event.target.matches(".status-form")) return;
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector("button");
  button.disabled = true;
  try {
    const result = await requestAdminApi(
      `/bookings/${encodeURIComponent(form.dataset.bookingId)}/status`,
      {
        method: "POST",
        body: JSON.stringify({ status: form.elements.status.value })
      }
    );
    setNotice(result.message);
    await Promise.all([loadBookings(), loadOverview()]);
  } catch (error) {
    reportError(error);
  } finally {
    button.disabled = false;
  }
});

document.getElementById("logoutButton").addEventListener("click", async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await requestAdminApi("/logout", { method: "POST", body: JSON.stringify({}) });
    showLogin("You have signed out.");
  } catch (error) {
    reportError(error);
  } finally {
    button.disabled = false;
  }
});

requestAdminApi("/me")
  .then(async result => {
    showAdmin(result.email);
    await loadAdminData();
  })
  .catch(error => {
    showLogin(error.status === 401 ? "" : error.message);
  });
