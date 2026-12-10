const profileId = new URLSearchParams(window.location.search).get("id");
const profileCard = document.getElementById("memberProfileCard");
const profileLoading = document.getElementById("memberProfileLoading");
const profileNotice = document.getElementById("memberProfileNotice");
const galleryPhoto = document.getElementById("memberGalleryPhoto");
const galleryEmpty = document.getElementById("memberGalleryEmpty");
const galleryPosition = document.getElementById("memberGalleryPosition");
const galleryCount = document.getElementById("memberGalleryCount");
const galleryDots = document.getElementById("memberGalleryDots");
const previousPhotoButton = document.getElementById("memberGalleryPrevious");
const nextPhotoButton = document.getElementById("memberGalleryNext");
const galleryFrame = document.getElementById("memberGalleryFrame");
let photos = [];
let currentPhoto = 0;
let touchStartX = null;

function showProfileNotice(message) {
  profileLoading.hidden = true;
  profileNotice.textContent = message;
  profileNotice.hidden = false;
}

function renderGallery() {
  galleryDots.replaceChildren();
  const hasPhotos = photos.length > 0;
  const hasMultiplePhotos = photos.length > 1;
  galleryPhoto.hidden = !hasPhotos;
  galleryEmpty.hidden = hasPhotos;
  galleryPosition.hidden = !hasPhotos;
  previousPhotoButton.hidden = !hasMultiplePhotos;
  nextPhotoButton.hidden = !hasMultiplePhotos;
  galleryCount.textContent = hasPhotos ? `${photos.length} ${photos.length === 1 ? "photo" : "photos"}` : "No photos";

  if (!hasPhotos) {
    galleryPosition.textContent = "";
    document.getElementById("memberGalleryHelp").hidden = true;
    return;
  }

  galleryPhoto.src = photos[currentPhoto];
  galleryPhoto.alt = `Photo ${currentPhoto + 1} of ${photos.length}`;
  galleryPosition.textContent = `${currentPhoto + 1} / ${photos.length}`;
  document.getElementById("memberGalleryHelp").hidden = !hasMultiplePhotos;
  previousPhotoButton.disabled = !hasMultiplePhotos;
  nextPhotoButton.disabled = !hasMultiplePhotos;

  photos.forEach((photo, index) => {
    const dot = document.createElement("button");
    dot.type = "button";
    dot.className = "member-gallery-dot";
    dot.setAttribute("aria-label", `Show photo ${index + 1} of ${photos.length}`);
    dot.setAttribute("aria-current", String(index === currentPhoto));
    dot.addEventListener("click", () => {
      currentPhoto = index;
      renderGallery();
    });
    galleryDots.append(dot);
  });
}

async function loadMemberProfile() {
  if (!profileId) {
    showProfileNotice("This profile link is missing its member ID.");
    return;
  }

  try {
    const response = await fetch(`/api/auth/profiles/${encodeURIComponent(profileId)}`, {
      credentials: "same-origin"
    });
    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error("The server returned an invalid response. Please try again.");
    }

    if (!response.ok) {
      if (response.status === 401) {
        window.location.assign("/auth.html");
        return;
      }
      throw new Error(result.message || "This profile is not available.");
    }

    const { user, profile } = result;
    try {
      const currentUser = JSON.parse(localStorage.getItem("sangai_current_user") || "null");
      document.getElementById("editMemberProfileLink").hidden = currentUser?.id !== user.id;
    } catch (error) {
      console.error("Could not check whether this is your profile.", error);
    }

    const initials = String(user.name || "?")
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map(part => part.charAt(0).toUpperCase())
      .join("") || "?";
    const avatar = document.getElementById("memberProfilePhoto");
    const avatarInitials = document.getElementById("memberProfileInitials");
    avatarInitials.textContent = initials;
    avatar.hidden = !profile.profilePictureDataUrl;
    avatarInitials.hidden = Boolean(profile.profilePictureDataUrl);
    if (profile.profilePictureDataUrl) avatar.src = profile.profilePictureDataUrl;

    document.title = `${user.name} — Sangai`;
    document.getElementById("memberProfileName").textContent = user.name;
    document.getElementById("memberProfileLocation").textContent = profile.location;
    document.getElementById("memberProfileBio").textContent = profile.bio;
    const interestList = document.getElementById("memberProfileInterests");
    const interests = String(profile.interests || "").split(",").map(value => value.trim()).filter(Boolean);
    interests.forEach(interest => {
      const chip = document.createElement("span");
      chip.className = "member-interest-chip";
      chip.textContent = interest;
      interestList.append(chip);
    });

    photos = Array.isArray(profile.galleryPhotos) ? profile.galleryPhotos.slice(0, 5) : [];
    renderGallery();
    profileLoading.hidden = true;
    profileCard.hidden = false;
  } catch (error) {
    showProfileNotice(error.message);
  }
}

previousPhotoButton.addEventListener("click", () => {
  currentPhoto = (currentPhoto - 1 + photos.length) % photos.length;
  renderGallery();
});

nextPhotoButton.addEventListener("click", () => {
  currentPhoto = (currentPhoto + 1) % photos.length;
  renderGallery();
});

galleryFrame.addEventListener("keydown", event => {
  if (event.key === "ArrowLeft" && photos.length > 1) {
    event.preventDefault();
    previousPhotoButton.click();
  } else if (event.key === "ArrowRight" && photos.length > 1) {
    event.preventDefault();
    nextPhotoButton.click();
  }
});

galleryFrame.addEventListener("pointerdown", event => {
  touchStartX = event.pointerType === "touch" ? event.clientX : null;
});

galleryFrame.addEventListener("pointerup", event => {
  if (touchStartX === null) return;
  const distance = event.clientX - touchStartX;
  touchStartX = null;
  if (Math.abs(distance) < 45 || photos.length < 2) return;
  if (distance < 0) nextPhotoButton.click();
  else previousPhotoButton.click();
});

galleryFrame.addEventListener("pointercancel", () => {
  touchStartX = null;
});

loadMemberProfile();
