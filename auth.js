
// SANGAI AUTH.JS

const API = (location.hostname === "localhost" || location.hostname === "127.0.0.1")
    ? `${location.protocol}//${location.hostname}:5000/api/auth`
    : "/api/auth";

// 1. Switch between Login and Signup
function switchTab(tab) {
    document.getElementById("loginForm").classList.toggle("active", tab === "login");
    document.getElementById("signupForm").classList.toggle("active", tab === "signup");

    document.getElementById("tabLogin").classList.toggle("active", tab === "login");
    document.getElementById("tabSignup").classList.toggle("active", tab === "signup");
    document.getElementById("tabIndicator").classList.toggle("signup", tab === "signup");
}

document.getElementById("tabLogin").onclick = () => switchTab("login");
document.getElementById("tabSignup").onclick = () => switchTab("signup");
document.getElementById("switchToSignup").onclick = () => switchTab("signup");
document.getElementById("switchToLogin").onclick = () => switchTab("login");

if (window.location.hash === "#signup") switchTab("signup");


// 2. Switch between Email and Phone
function switchMethod(type, method) {
    const email = document.getElementById(type + "EmailFields");
    const phone = document.getElementById(type + "PhoneFields");

    email.classList.toggle("hidden", method !== "email");
    phone.classList.toggle("hidden", method !== "phone");

    document.getElementById(type + "EmailMethod").classList.toggle("active", method === "email");
    document.getElementById(type + "PhoneMethod").classList.toggle("active", method === "phone");
}

document.getElementById("loginEmailMethod").onclick = () => switchMethod("login", "email");
document.getElementById("loginPhoneMethod").onclick = () => switchMethod("login", "phone");
document.getElementById("signupEmailMethod").onclick = () => switchMethod("signup", "email");
document.getElementById("signupPhoneMethod").onclick = () => switchMethod("signup", "phone");


// 3. Show / Hide Password
function togglePassword(inputId, buttonId) {
    const input = document.getElementById(inputId);
    const button = document.getElementById(buttonId);

    button.onclick = () => {
        input.type = input.type === "password" ? "text" : "password";
        button.setAttribute("aria-pressed", String(input.type === "text"));
        button.querySelector(".eye-open").style.display = input.type === "text" ? "none" : "block";
        button.querySelector(".eye-closed").style.display = input.type === "text" ? "block" : "none";
    };
}

togglePassword("loginPassword", "loginPasswordToggle");
togglePassword("signupPassword", "signupPasswordToggle");


// 4. Password Strength
document.getElementById("signupPassword").oninput = function () {
    const password = this.value;
    const bars = document.querySelectorAll(".strength-bar");

    let score = 0;
    if (password.length >= 8) score++;
    if (/[A-Z]/.test(password)) score++;
    if (/[0-9]/.test(password)) score++;
    if (/[^A-Za-z0-9]/.test(password)) score++;

    bars.forEach((bar, i) => {
        bar.classList.toggle("active", i < score);
    });

    document.getElementById("strengthText").textContent =
        ["", "Weak", "Fair", "Good", "Strong"][score];
};


// 5. Show Messages
function message(text, type = "success") {
    const toast = document.getElementById("authToast");
    document.getElementById("toastMessage").textContent = text;
    toast.classList.toggle("error", type === "error");
    toast.setAttribute("role", type === "error" ? "alert" : "status");
    toast.classList.add("show");

    setTimeout(() => toast.classList.remove("show"), 3000);
}

function finishAuthentication(result) {
    localStorage.setItem("sangai_current_user", JSON.stringify(result.user));
    sessionStorage.setItem("sangai_auth_success", result.message || "Signed in successfully.");
    location.href = "index.html";
}


// 6. Send Data to Backend
async function sendData(route, data) {
    let response;
    try {
        response = await fetch(API + route, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify(data)
        });
    } catch {
        throw new Error("Unable to reach the server. Run 'node server.js' and open http://localhost:5000/auth.html");
    }

    const result = await response.json().catch(() => ({}));

    if (!response.ok) throw new Error(result.message || "Something went wrong");

    return result;
}


// 7. Account creation
async function registerAccount(e, phoneSignup = false) {
    e.preventDefault();

    try {
        const result = await sendData("/register", {
            name: document.getElementById(phoneSignup ? "signupPhoneName" : "signupName").value,
            email: phoneSignup ? "" : document.getElementById("signupEmail").value,
            phone: phoneSignup ? getPhone("signupPhone") : "",
            verificationCode: phoneSignup ? phoneCodeInput.value : "",
            password: document.getElementById(phoneSignup ? "signupPhonePassword" : "signupPassword").value
        });

        finishAuthentication(result);
    } catch (error) {
        message(error.message, "error");
    }
}

document.getElementById("signupEmailFields").onsubmit = e => registerAccount(e);
document.getElementById("signupPhoneFields").onsubmit = e => registerAccount(e, true);

let phoneCodeSent = false;
const phoneCodeGroup = document.getElementById("phoneVerificationCodeGroup");
const phoneCodeInput = document.getElementById("signupPhoneCode");
const sendPhoneCodeButton = document.getElementById("sendPhoneCodeBtn");

sendPhoneCodeButton.onclick = async function () {
    try {
        const phone = getPhone("signupPhone");
        sendPhoneCodeButton.disabled = true;
        const result = await sendData("/phone/send-code", { phone });
        phoneCodeSent = true;
        phoneCodeGroup.classList.remove("hidden");
        phoneCodeInput.disabled = false;
        phoneCodeInput.required = true;
        phoneCodeInput.focus();
        sendPhoneCodeButton.textContent = "Send a new code";
        message(result.message || "Verification code sent.");
    } catch (error) {
        message(error.message, "error");
    } finally {
        sendPhoneCodeButton.disabled = false;
    }
};

document.getElementById("signupPhone").addEventListener("input", () => {
    if (!phoneCodeSent) return;
    phoneCodeSent = false;
    phoneCodeGroup.classList.add("hidden");
    phoneCodeInput.disabled = true;
    phoneCodeInput.required = false;
    phoneCodeInput.value = "";
    sendPhoneCodeButton.textContent = "Send verification code";
});

document.getElementById("passwordResetForm").onsubmit = async function (e) {
    e.preventDefault();
    const password = document.getElementById("resetPassword").value;
    const confirmPassword = document.getElementById("resetPasswordConfirm").value;
    if (password !== confirmPassword) {
        message("The passwords do not match.", "error");
        return;
    }

    try {
        const result = await sendData("/reset-password", {
            token: new URLSearchParams(location.search).get("resetToken"),
            password
        });
        history.replaceState(null, "", location.pathname);
        document.getElementById("authTabs").style.display = "";
        document.getElementById("resetForm").classList.remove("active");
        switchTab("login");
        message(result.message || "Password reset successfully.");
    } catch (error) {
        message(error.message, "error");
    }
};

document.getElementById("resetBackToLogin").onclick = () => {
    history.replaceState(null, "", location.pathname);
    document.getElementById("authTabs").style.display = "";
    document.getElementById("resetForm").classList.remove("active");
    switchTab("login");
};

const resetToken = new URLSearchParams(location.search).get("resetToken");
if (resetToken) {
    document.getElementById("authTabs").style.display = "none";
    document.getElementById("loginForm").classList.remove("active");
    document.getElementById("signupForm").classList.remove("active");
    document.getElementById("resetForm").classList.add("active");
}

// 8. Email Login
document.getElementById("loginEmailFields").onsubmit = async function (e) {
    e.preventDefault();

    try {
        const result = await sendData("/login", {
            email: document.getElementById("loginEmail").value,
            password: document.getElementById("loginPassword").value,
            rememberMe: document.getElementById("rememberMe").checked
        });

        finishAuthentication(result);
    } catch (error) {
        message(error.message, "error");
    }
};


// 9. Phone Number Format
function getPhone(id) {
    let number = document.getElementById(id).value.replace(/\D/g, "");

    if (number.startsWith("977")) number = number.slice(3);

    if (!/^(97|98)\d{8}$/.test(number)) {
        throw new Error("Enter a valid Nepal phone number.");
    }

    return "+977" + number;
}


// 10. Phone and email both authenticate with account passwords.
document.getElementById("loginPhoneFields").onsubmit = async function (e) {
    e.preventDefault();
    try {
        const result = await sendData("/login", {
            identifier: getPhone("loginPhone"),
            password: document.getElementById("loginPhonePassword").value,
            rememberMe: document.getElementById("rememberMe").checked
        });
        finishAuthentication(result);
    } catch (error) {
        message(error.message, "error");
    }
};


// 13. Google and GitHub Login
function startOAuth(provider) {
    location.href = `${API}/${provider}`;
}

document.getElementById("googleLoginBtn").onclick =
document.getElementById("googleSignupBtn").onclick = () => startOAuth("google");

document.getElementById("githubLoginBtn").onclick =
document.getElementById("githubSignupBtn").onclick = () => startOAuth("github");

async function handleOAuthReturn() {
    const params = new URLSearchParams(location.search);
    const oauthError = params.get("oauthError");
    if (oauthError) {
        message(oauthError, "error");
        return;
    }
    if (params.get("oauth") !== "success") return;

    try {
        const response = await fetch(`${API}/me`, { credentials: "include" });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.user) {
            throw new Error(result.message || "Unable to complete sign-in.");
        }
        finishAuthentication({ user: result.user, message: "Signed in successfully." });
    } catch (error) {
        message(error.message, "error");
    }
}

handleOAuthReturn();


// 14. Forgot Password
document.getElementById("forgotPassword").onclick = async function (e) {
    e.preventDefault();

    const email = document.getElementById("loginEmail").value;

    if (!email) return message("Enter your email first.", "error");

    try {
        const result = await sendData("/forgot-password", { email });
        message(result.message || "Check your email.");
    } catch (error) {
        message(error.message, "error");
    }
};
