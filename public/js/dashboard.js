const dashboardApi = "/api/auth";
const bookingList = document.getElementById("bookingList");
let dashboardData;

async function requestDashboardApi(route, options = {}) {
  let response;
  try {
    response = await fetch(`${dashboardApi}${route}`, {
      credentials: "same-origin",
      ...options,
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...options.headers
      }
    });
  } catch (error) {
    throw new Error("Unable to reach the server. Check your connection and try again.");
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("The server returned an invalid response. Please try again.");
  }
  if (!response.ok) {
    if (response.status === 401) {
      window.location.assign("/auth.html");
      return null;
    }
    throw new Error(result.message || "The request could not be completed.");
  }
  return result;
}

function initials(name) {
  return String(name || "?")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map(part => part.charAt(0).toUpperCase())
    .join("") || "?";
}

function setFeedback(id, text, isError = false) {
  const feedback = document.getElementById(id);
  feedback.textContent = text;
  feedback.classList.toggle("is-error", isError);
  feedback.setAttribute("role", isError ? "alert" : "status");
}

function renderAccount() {
  const { user } = dashboardData;
  const accountInitials = initials(user.name);
  const contact = user.email || user.phone || "";

  document.getElementById("welcomeName").textContent = user.name.split(/\s+/)[0];
  document.getElementById("sidebarName").textContent = user.name;
  document.getElementById("sidebarContact").textContent = contact;
  document.getElementById("sidebarAvatar").textContent = accountInitials;
  document.getElementById("topbarAvatar").textContent = accountInitials;
  document.getElementById("topbarAvatar").setAttribute("aria-label", `Open ${user.name}'s profile`);
}

function formatBookingDate(dateValue) {
  const date = new Date(`${dateValue}T00:00:00`);
  return {
    month: date.toLocaleDateString(undefined, { month: "short" }).toUpperCase(),
    day: date.toLocaleDateString(undefined, { day: "2-digit" }),
    weekday: date.toLocaleDateString(undefined, { weekday: "short" }).toUpperCase()
  };
}

function renderBookings() {
  const bookings = dashboardData.bookings;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const upcomingBookings = bookings.filter(booking =>
    booking.status !== "Cancelled" && new Date(`${booking.date}T00:00:00`) >= today
  );
  document.getElementById("bookingCount").textContent = String(bookings.length);
  document.getElementById("navBookingCount").textContent = String(bookings.length);
  document.getElementById("upcomingBookingCount").textContent = String(upcomingBookings.length);
  document.getElementById("totalBookingCount").textContent = String(bookings.length);

  bookingList.replaceChildren();
  if (bookings.length === 0) {
    const emptyState = document.createElement("p");
    emptyState.className = "empty-state";
    emptyState.textContent = "You haven’t made any booking requests yet. Start planning your first Sangai moment.";
    bookingList.append(emptyState);
    return;
  }

  for (const booking of bookings) {
    const date = formatBookingDate(booking.date);
    const item = document.createElement("article");
    item.className = "booking-item";

    const dateTile = document.createElement("div");
    dateTile.className = "date-tile";
    for (const [tag, className, value] of [
      ["span", "", date.month],
      ["strong", "", date.day],
      ["small", "", date.weekday]
    ]) {
      const element = document.createElement(tag);
      if (className) element.className = className;
      element.textContent = value;
      dateTile.append(element);
    }

    const details = document.createElement("div");
    details.className = "booking-details";
    const titleRow = document.createElement("div");
    titleRow.className = "booking-title-row";
    const title = document.createElement("h3");
    title.textContent = booking.activity;
    const status = document.createElement("span");
    status.className = `status-pill ${booking.status.toLowerCase()}`;
    status.textContent = booking.status;
    titleRow.append(title, status);

    const metadata = document.createElement("p");
    metadata.className = "booking-meta";
    metadata.textContent = [
      booking.companion ? `With ${booking.companion}` : "",
      booking.location
    ].filter(Boolean).join(" · ");

    const time = document.createElement("p");
    time.className = "booking-time";
    const parsedTime = new Date(`2000-01-01T${booking.time}:00`);
    time.textContent = ` ${parsedTime.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;

    details.append(titleRow, metadata, time);
    item.append(dateTile, details);

    if (booking.status === "Pending") {
      const cancelButton = document.createElement("button");
      cancelButton.type = "button";
      cancelButton.className = "cancel-booking";
      cancelButton.dataset.bookingId = booking.id;
      cancelButton.textContent = "Cancel request";
      item.append(cancelButton);
    }
    bookingList.append(item);
  }
}

function renderSettings() {
  document.getElementById("emailUpdates").checked = dashboardData.settings.emailUpdates;
  document.getElementById("smsUpdates").checked = dashboardData.settings.smsUpdates;
}

async function loadDashboard() {
  const result = await requestDashboardApi("/dashboard");
  if (!result) return;
  dashboardData = result;
  renderAccount();
  renderBookings();
  renderSettings();

  const profileAction = new URLSearchParams(window.location.search).get("profile");
  if (profileAction === "created" || profileAction === "saved") {
    const notice = document.getElementById("dashboardNotice");
    notice.textContent = profileAction === "created"
      ? "Your profile is ready. Welcome to your Sangai dashboard!"
      : "Your profile changes have been saved.";
    notice.hidden = false;
    window.history.replaceState({}, "", window.location.pathname);
  }
}

document.getElementById("todayLabel").textContent = new Date().toLocaleDateString(undefined, {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric"
});

document.querySelectorAll("[data-open-booking]").forEach(button => {
  button.addEventListener("click", () => {
    setFeedback("bookingFeedback", "");
    document.getElementById("bookingDialog").showModal();
  });
});

document.getElementById("closeBookingDialog").addEventListener("click", () => {
  document.getElementById("bookingDialog").close();
});

document.getElementById("bookingForm").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = form.querySelector('[type="submit"]');
  submitButton.disabled = true;
  setFeedback("bookingFeedback", "");

  const formData = new FormData(form);
  const booking = Object.fromEntries(formData.entries());
  try {
    const result = await requestDashboardApi("/bookings", {
      method: "POST",
      body: JSON.stringify(booking)
    });
    if (!result) return;
    document.getElementById("bookingDialog").close();
    form.reset();
    await loadDashboard();
    document.getElementById("dashboardNotice").textContent = result.message;
    document.getElementById("dashboardNotice").hidden = false;
  } catch (error) {
    setFeedback("bookingFeedback", error.message, true);
  } finally {
    submitButton.disabled = false;
  }
});

bookingList.addEventListener("click", async event => {
  const button = event.target.closest("[data-booking-id]");
  if (!button) return;

  button.disabled = true;
  try {
    const result = await requestDashboardApi(`/bookings/${encodeURIComponent(button.dataset.bookingId)}/cancel`, {
      method: "POST",
      body: JSON.stringify({})
    });
    if (!result) return;
    await loadDashboard();
  } catch (error) {
    button.disabled = false;
    document.getElementById("dashboardNotice").textContent = error.message;
    document.getElementById("dashboardNotice").classList.add("is-error");
    document.getElementById("dashboardNotice").hidden = false;
  }
});

document.getElementById("settingsForm").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = form.querySelector('[type="submit"]');
  submitButton.disabled = true;
  setFeedback("settingsFeedback", "");

  const settings = {
    emailUpdates: form.elements.emailUpdates.checked,
    smsUpdates: form.elements.smsUpdates.checked
  };
  try {
    const result = await requestDashboardApi("/settings", {
      method: "POST",
      body: JSON.stringify(settings)
    });
    if (!result) return;
    dashboardData.settings = result.settings;
    setFeedback("settingsFeedback", result.message);
  } catch (error) {
    setFeedback("settingsFeedback", error.message, true);
  } finally {
    submitButton.disabled = false;
  }
});

document.getElementById("logoutButton").addEventListener("click", async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const result = await requestDashboardApi("/logout", {
      method: "POST",
      body: JSON.stringify({})
    });
    if (!result) return;
    try {
      localStorage.removeItem("sangai_current_user");
    } catch (error) {
      console.error("Could not clear the locally cached account.", error);
    }
    window.location.assign("/index.html");
  } catch (error) {
    button.disabled = false;
    document.getElementById("dashboardNotice").textContent = error.message;
    document.getElementById("dashboardNotice").classList.add("is-error");
    document.getElementById("dashboardNotice").hidden = false;
  }
});

loadDashboard().catch(error => {
  document.getElementById("dashboardNotice").textContent = error.message;
  document.getElementById("dashboardNotice").classList.add("is-error");
  document.getElementById("dashboardNotice").hidden = false;
});
