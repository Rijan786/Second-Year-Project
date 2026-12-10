const profileApi = "/api/auth/profile";
const profileForm = document.getElementById("accountProfileForm");
const profilePictureInput = document.getElementById("profilePicture");
const profileGalleryInput = document.getElementById("profileGalleryInput");
const profileGalleryGrid = document.getElementById("profileGalleryGrid");
const profileGalleryCount = document.getElementById("profileGalleryCount");
const profileGalleryError = document.getElementById("profileGalleryError");
const profilePhotoPreview = document.getElementById("profilePhotoPreview");
const profilePhotoPlaceholder = document.getElementById("profilePhotoPlaceholder");
const removeProfilePictureButton = document.getElementById("removeProfilePicture");
const profileLoading = document.getElementById("profileLoading");
const profilePageNotice = document.getElementById("profilePageNotice");
const profileFormFeedback = document.getElementById("profileFormFeedback");
const profileStepMessage = document.getElementById("profileStepMessage");
const profileCelebration = document.getElementById("profileCelebration");
const interestInputs = Array.from(document.querySelectorAll('input[name="interestOption"]'));
const interestFieldset = document.getElementById("interestFieldset");
const interestError = document.getElementById("interestError");
const customInterestsInput = document.getElementById("profileCustomInterests");
const nextStepButton = document.getElementById("nextStepButton");
const previousStepButton = document.getElementById("previousStepButton");
const saveProfileButton = document.getElementById("saveProfileButton");
const progressTrack = document.querySelector(".profile-progress-track");
const progressFill = document.getElementById("profileProgressFill");
const profileStepLabel = document.getElementById("profileStepLabel");
const wizardSteps = Array.from(document.querySelectorAll(".wizard-step"));
let profilePictureDataUrl = null;
let galleryPhotosDataUrls = [];
let currentStep = 1;
let profileIsComplete = false;

function setFormDisabled(disabled) {
  profileForm.querySelectorAll("input, textarea, button").forEach(control => {
    control.disabled = disabled;
  });
  profileForm.setAttribute("aria-busy", String(disabled));
}

function setProfileFeedback(text, isError = false) {
  profileFormFeedback.textContent = text;
  profileFormFeedback.classList.toggle("is-error", isError);
  profileFormFeedback.setAttribute("role", isError ? "alert" : "status");
}

function showProfilePageError(text) {
  profilePageNotice.textContent = text;
  profilePageNotice.hidden = false;
}

function setInterestError(text) {
  interestError.textContent = text;
  interestError.hidden = !text;
  interestFieldset.setAttribute("aria-invalid", String(Boolean(text)));
}

function setGalleryError(text) {
  profileGalleryError.textContent = text;
  profileGalleryError.hidden = !text;
}

function updateStepMessage() {
  let message = "✨ Your next adventure might start here!";
  if (currentStep === 2) {
    const selected = interestInputs.filter(input => input.checked).map(input => input.value);
    message = selected.includes("Hiking")
      ? "🥾 Oh, you love hiking? There are more explorers here!"
      : selected.includes("Nature Exploration")
        ? "🌿 Oh, you love exploring! There are more adventurers here."
        : selected.length ? "💚 Nice! We are getting to know you." : "☕ Coffee tastes better with good company.";
  } else if (currentStep === 3) {
    message = "🌿 Almost there! Let's introduce you to the community.";
  }
  profileStepMessage.lastElementChild.textContent = message;
  profileStepMessage.classList.remove("is-updated");
  requestAnimationFrame(() => profileStepMessage.classList.add("is-updated"));
}

function updateIntroductionPreview() {
  const name = document.getElementById("profileFullName").value.trim();
  const location = document.getElementById("profileLocation").value.trim();
  const bio = document.getElementById("profileBio").value.trim();
  const previewName = document.getElementById("profilePreviewName");
  const previewLocation = document.getElementById("profilePreviewLocation");
  const previewBio = document.getElementById("profilePreviewBio");
  const previewInitial = document.getElementById("profilePreviewInitial");

  previewName.textContent = name || "Your name";
  previewLocation.textContent = location || "Your city";
  previewBio.textContent = bio || "Your lovely introduction will appear here.";
  previewInitial.textContent = name.charAt(0).toUpperCase() || "S";

  const previewPhoto = document.getElementById("profilePreviewPhoto");
  previewPhoto.hidden = !profilePictureDataUrl;
  previewInitial.hidden = Boolean(profilePictureDataUrl);
  if (profilePictureDataUrl) previewPhoto.src = profilePictureDataUrl;
  else previewPhoto.removeAttribute("src");

  const selected = interestInputs.filter(input => input.checked).map(input => input.value);
  const custom = customInterestsInput.value.split(",").map(value => value.trim()).filter(Boolean);
  const interests = document.getElementById("profilePreviewInterests");
  interests.replaceChildren();
  [...selected, ...custom].slice(0, 4).forEach(interest => {
    const chip = document.createElement("span");
    chip.textContent = interest;
    interests.append(chip);
  });
  if (interests.childElementCount === 0) {
    const hint = document.createElement("span");
    hint.textContent = "Your interests will show here";
    interests.append(hint);
  }
}

function celebrateProfileCreation() {
  const confetti = ["✦", "✿", "♥", "✧", "☀"];
  profileCelebration.replaceChildren();
  confetti.forEach((symbol, index) => {
    const piece = document.createElement("span");
    piece.className = "profile-celebration-piece";
    piece.textContent = symbol;
    piece.style.setProperty("--piece-index", String(index));
    profileCelebration.append(piece);
  });
  profileCelebration.classList.add("is-celebrating");
  window.setTimeout(() => {
    profileCelebration.classList.remove("is-celebrating");
    profileCelebration.replaceChildren();
  }, 1800);
}

function renderProfileGallery() {
  profileGalleryCount.textContent = `${galleryPhotosDataUrls.length} / 5`;
  profileGalleryGrid.replaceChildren();

  for (let index = 0; index < 5; index += 1) {
    const tile = document.createElement("div");
    tile.className = "profile-gallery-tile";
    if (galleryPhotosDataUrls[index]) {
      const image = document.createElement("img");
      image.src = galleryPhotosDataUrls[index];
      image.alt = `Gallery photo ${index + 1}`;
      const removeButton = document.createElement("button");
      removeButton.type = "button";
      removeButton.className = "profile-gallery-remove";
      removeButton.dataset.removeGalleryPhoto = String(index);
      removeButton.setAttribute("aria-label", `Remove gallery photo ${index + 1}`);
      removeButton.textContent = "×";
      tile.append(image, removeButton);
    } else {
      tile.classList.add("is-empty");
      const marker = document.createElement("span");
      marker.setAttribute("aria-hidden", "true");
      marker.textContent = "+";
      tile.append(marker);
    }
    profileGalleryGrid.append(tile);
  }
}

function updateInterestCard(input) {
  input.closest(".interest-card").classList.toggle("is-selected", input.checked);
}

function updatePhotoPreview(dataUrl, name = "") {
  profilePictureDataUrl = dataUrl;
  profilePhotoPreview.hidden = !dataUrl;
  profilePhotoPlaceholder.hidden = Boolean(dataUrl);
  removeProfilePictureButton.hidden = !dataUrl;
  const initial = name.trim().charAt(0).toUpperCase() || "S";
  profilePhotoPlaceholder.textContent = initial;

  if (dataUrl) {
    profilePhotoPreview.src = dataUrl;
  } else {
    profilePhotoPreview.removeAttribute("src");
  }
  updateIntroductionPreview();
}

function getProfileInterests() {
  const selected = interestInputs.filter(input => input.checked).map(input => input.value);
  const custom = customInterestsInput.value.trim();
  return [...selected, ...(custom ? [custom] : [])].join(", ");
}

function goToStep(step) {
  currentStep = step;
  wizardSteps.forEach(section => {
    section.hidden = Number(section.dataset.step) !== step;
  });

  document.querySelectorAll("[data-step-indicator]").forEach(indicator => {
    const indicatorStep = Number(indicator.dataset.stepIndicator);
    indicator.classList.toggle("is-current", indicatorStep === step);
    indicator.classList.toggle("is-complete", indicatorStep < step);
    if (indicatorStep === step) {
      indicator.setAttribute("aria-current", "step");
    } else {
      indicator.removeAttribute("aria-current");
    }
  });

  profileStepLabel.textContent = `Step ${step} of 3`;
  progressTrack.setAttribute("aria-valuenow", String(step));
  progressTrack.setAttribute("aria-valuetext", `Step ${step} of 3`);
  progressFill.style.width = `${(step / 3) * 100}%`;
  previousStepButton.hidden = step === 1;
  nextStepButton.hidden = step === 3;
  saveProfileButton.hidden = step !== 3;
  updateStepMessage();
  setProfileFeedback("");
  wizardSteps[step - 1].querySelector("h2").focus({ preventScroll: true });
}

function validateCurrentStep() {
  const currentSection = wizardSteps[currentStep - 1];
  if (currentStep === 2) {
    const interests = getProfileInterests();
    if (interests.length < 2) {
      setInterestError("Choose at least one interest or add your own (at least 2 characters).");
      interestInputs[0].focus();
      return false;
    }
    if (interests.length > 300) {
      setInterestError("Keep your interests to 300 characters or fewer.");
      customInterestsInput.focus();
      return false;
    }
    setInterestError("");
    return true;
  }

  const invalidField = Array.from(currentSection.querySelectorAll("input, textarea"))
    .find(field => !field.checkValidity());
  if (invalidField) {
    invalidField.reportValidity();
    invalidField.focus();
    return false;
  }
  return true;
}

async function requestProfileApi(options = {}) {
  let response;
  try {
    response = await fetch(profileApi, {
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

function readImageAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      if (typeof reader.result !== "string") {
        reject(new Error("Could not read that picture. Choose another image."));
        return;
      }
      resolve(reader.result);
    });
    reader.addEventListener("error", () => reject(new Error("Could not read that picture. Choose another image.")));
    reader.readAsDataURL(file);
  });
}

function loadSavedInterests(interests) {
  const knownInterests = new Map(interestInputs.map(input => [input.value.toLocaleLowerCase(), input]));
  const legacyInterests = new Map([
    ["coffee & cafes", "coffee and cafes"],
    ["travel & day trips", "travelling"],
    ["food & local spots", "food exploration"],
    ["live music", "music"],
    ["outdoors", "nature exploration"],
    ["board games", "gaming"]
  ]);
  const customInterests = [];
  String(interests || "").split(",").map(value => value.trim()).filter(Boolean).forEach(interest => {
    const normalized = interest.toLocaleLowerCase();
    const known = knownInterests.get(legacyInterests.get(normalized) || normalized);
    if (known) {
      known.checked = true;
      updateInterestCard(known);
    } else {
      customInterests.push(interest);
    }
  });
  customInterestsInput.value = customInterests.join(", ");
}

async function loadProfile() {
  setFormDisabled(true);
  try {
    const result = await requestProfileApi();
    if (!result) return;

    if (result.isComplete && new URLSearchParams(window.location.search).get("view") === "1") {
      if (!result.user.id) {
        throw new Error("Your profile is complete, but we couldn't open your profile page.");
      }
      window.location.replace(`/member-profile.html?id=${encodeURIComponent(result.user.id)}`);
      return;
    }

    document.getElementById("profileFullName").value = result.user.name || "";
    document.getElementById("profilePhoneNumber").value = result.profile.profilePhone || "";
    document.getElementById("profileLocation").value = result.profile.location || "";
    document.getElementById("profileBio").value = result.profile.bio || "";
    loadSavedInterests(result.profile.interests);
    updatePhotoPreview(result.profile.profilePictureDataUrl, result.user.name);
    galleryPhotosDataUrls = Array.isArray(result.profile.galleryPhotos)
      ? result.profile.galleryPhotos.slice(0, 5)
      : [];
    renderProfileGallery();
    profileIsComplete = result.isComplete;
    saveProfileButton.innerHTML = profileIsComplete
      ? 'Save my changes <span aria-hidden="true">✨</span>'
      : 'Create my profile <span aria-hidden="true">✨</span>';
    document.getElementById("bioCharacterCount").textContent =
      `${document.getElementById("profileBio").value.length} / 500`;
    updateIntroductionPreview();
    updateStepMessage();
    document.body.classList.remove("profile-checking");
    profileLoading.hidden = true;
    setFormDisabled(false);
  } catch (error) {
    document.body.classList.remove("profile-checking");
    profileLoading.hidden = true;
    showProfilePageError(`${error.message} Refresh this page to try again.`);
  }
}

profilePictureInput.addEventListener("change", async () => {
  const [file] = profilePictureInput.files || [];
  if (!file) return;

  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    profilePictureInput.value = "";
    setProfileFeedback("Choose a PNG, JPEG, or WebP image.", true);
    return;
  }
  if (file.size > 1024 * 1024) {
    profilePictureInput.value = "";
    setProfileFeedback("Choose an image smaller than 1 MB.", true);
    return;
  }

  try {
    const dataUrl = await readImageAsDataUrl(file);
    updatePhotoPreview(dataUrl, document.getElementById("profileFullName").value);
    setProfileFeedback("");
  } catch (error) {
    profilePictureInput.value = "";
    setProfileFeedback(error.message, true);
  }
});

profileGalleryInput.addEventListener("change", async () => {
  const files = Array.from(profileGalleryInput.files || []);
  profileGalleryInput.value = "";
  if (files.length === 0) return;

  if (galleryPhotosDataUrls.length + files.length > 5) {
    setGalleryError("Your gallery can have up to 5 photos. Remove a photo before adding more.");
    return;
  }
  const invalidFile = files.find(file =>
    !["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 1024 * 1024
  );
  if (invalidFile) {
    setGalleryError("Choose PNG, JPEG, or WebP photos no larger than 1 MB each.");
    return;
  }

  try {
    const newPhotos = await Promise.all(files.map(readImageAsDataUrl));
    galleryPhotosDataUrls = [...galleryPhotosDataUrls, ...newPhotos];
    renderProfileGallery();
    setGalleryError("");
  } catch (error) {
    setGalleryError(error.message);
  }
});

profileGalleryGrid.addEventListener("click", event => {
  const removeButton = event.target.closest("[data-remove-gallery-photo]");
  if (!removeButton) return;
  galleryPhotosDataUrls.splice(Number(removeButton.dataset.removeGalleryPhoto), 1);
  renderProfileGallery();
  setGalleryError("");
});

document.getElementById("profileFullName").addEventListener("input", event => {
  if (!profilePictureDataUrl) {
    profilePhotoPlaceholder.textContent =
      event.currentTarget.value.trim().charAt(0).toUpperCase() || "S";
  }
  updateIntroductionPreview();
});
document.getElementById("profileLocation").addEventListener("input", updateIntroductionPreview);
document.getElementById("profileBio").addEventListener("input", event => {
  document.getElementById("bioCharacterCount").textContent = `${event.currentTarget.value.length} / 500`;
  updateIntroductionPreview();
  profileStepMessage.lastElementChild.textContent = event.currentTarget.value.trim()
    ? "💚 Your profile is starting to look great!"
    : "🌿 Almost there! Let's introduce you to the community.";
});

interestInputs.forEach(input => input.addEventListener("change", () => {
  updateInterestCard(input);
  setInterestError("");
  updateIntroductionPreview();
  updateStepMessage();
}));
customInterestsInput.addEventListener("input", () => {
  setInterestError("");
  updateIntroductionPreview();
});

removeProfilePictureButton.addEventListener("click", () => {
  profilePictureInput.value = "";
  updatePhotoPreview(null, document.getElementById("profileFullName").value);
  setProfileFeedback("");
});

nextStepButton.addEventListener("click", () => {
  setProfileFeedback("");
  if (validateCurrentStep()) goToStep(currentStep + 1);
});

previousStepButton.addEventListener("click", () => {
  if (currentStep > 1) goToStep(currentStep - 1);
});

profileForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (currentStep < 3) {
    if (validateCurrentStep()) goToStep(currentStep + 1);
    return;
  }
  if (!validateCurrentStep()) return;

  const interests = getProfileInterests();
  if (interests.length > 300) {
    goToStep(2);
    setInterestError("Keep your interests to 300 characters or fewer.");
    return;
  }

  const profile = {
    name: document.getElementById("profileFullName").value.trim(),
    profilePhone: document.getElementById("profilePhoneNumber").value.trim(),
    location: document.getElementById("profileLocation").value.trim(),
    bio: document.getElementById("profileBio").value.trim(),
    interests,
    profilePicture: profilePictureDataUrl,
    galleryPhotos: galleryPhotosDataUrls,
    completeProfile: true
  };

  setProfileFeedback("");
  saveProfileButton.disabled = true;
  saveProfileButton.innerHTML = '<span class="save-spinner" aria-hidden="true"></span> Saving your profile…';
  setFormDisabled(true);

  try {
    const result = await requestProfileApi({
      method: "POST",
      body: JSON.stringify(profile)
    });
    if (!result) return;
    try {
      localStorage.setItem("sangai_current_user", JSON.stringify(result.user));
    } catch (error) {
      console.error("Could not update the locally cached account name.", error);
    }
    if (!result.isComplete || !result.user.id) {
      throw new Error("Your profile was saved, but we couldn't open your profile page. Refresh and try again.");
    }
    profileIsComplete = true;
    setProfileFeedback("Your profile is ready. Taking you to your profile…");
    celebrateProfileCreation();
    window.setTimeout(() => {
      window.location.assign(`/member-profile.html?id=${encodeURIComponent(result.user.id)}`);
    }, 650);
    return;
  } catch (error) {
    setProfileFeedback(error.message, true);
  } finally {
    saveProfileButton.disabled = false;
    setFormDisabled(false);
    saveProfileButton.innerHTML = profileIsComplete
      ? 'Save my changes <span aria-hidden="true">✨</span>'
      : 'Create my profile <span aria-hidden="true">✨</span>';
  }
});

loadProfile();
