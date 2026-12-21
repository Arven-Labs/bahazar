"""Configuração comum a todos os ambientes. Nada aqui contém segredo."""

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent.parent

INSTALLED_APPS = [
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "rest_framework",
    "allauth",
    "allauth.account",
    "allauth.headless",
    "apps.core",
    "apps.accounts",
    "apps.rooms",
    "apps.economy",
    "apps.friends",
    "apps.catalog",
    "apps.inventory",
    "apps.trades",
    "apps.marketplace",
    "apps.cases",
    "apps.battles",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
    "allauth.account.middleware.AccountMiddleware",
    # Por último: roda logo depois da view (ADR 0022). Os redirecionamentos do Common e do Security
    # saem sem o header (sem corpo nem dado de usuário).
    "apps.core.middleware.ApiNoStoreMiddleware",
]

ROOT_URLCONF = "config.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "config.wsgi.application"
ASGI_APPLICATION = "config.asgi.application"

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": os.environ.get("DB_NAME", "bahazar"),
        "USER": os.environ.get("DB_USER", "bahazar"),
        "PASSWORD": os.environ.get("DB_PASSWORD", ""),
        "HOST": os.environ.get("DB_HOST", "localhost"),
        "PORT": os.environ.get("DB_PORT", "5432"),
    }
}

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {
        "NAME": "django.contrib.auth.password_validation.MinimumLengthValidator",
        "OPTIONS": {"min_length": 10},
    },
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    # A lista do Django é em inglês; esta soma uma lista nossa, em português (PENDING L28).
    {"NAME": "apps.accounts.validators.SenhaComumEmPortuguesValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "pt-br"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# --- Autenticação (ADR 0008; SEGURANCA §4) ---------------------------------------------------
AUTH_USER_MODEL = "accounts.User"

AUTHENTICATION_BACKENDS = [
    "django.contrib.auth.backends.ModelBackend",
    "allauth.account.auth_backends.AuthenticationBackend",
]

# Sessão por cookie HttpOnly (JavaScript não lê) + CSRF. O cookie de CSRF, ao contrário, precisa
# ser legível pelo frontend para ele devolver o token no cabeçalho `X-CSRFToken`.
SESSION_COOKIE_HTTPONLY = True
SESSION_COOKIE_SAMESITE = "Lax"
SESSION_COOKIE_AGE = 60 * 60 * 24 * 14  # 14 dias
CSRF_COOKIE_HTTPONLY = False

# allauth, modo headless (só API JSON, cliente "browser"). Sem telas HTML do allauth.
ACCOUNT_LOGIN_METHODS = {"username", "email"}
ACCOUNT_SIGNUP_FIELDS = ["username*", "email*", "password1*"]
# "optional" por enquanto (ainda não há provedor de e-mail); passa a "mandatory" antes do deploy.
ACCOUNT_EMAIL_VERIFICATION = "optional"
ACCOUNT_PRESERVE_USERNAME_CASING = False  # grava em minúsculas
ACCOUNT_USERNAME_MIN_LENGTH = 3
ACCOUNT_USERNAME_BLACKLIST = [
    "admin",
    "administrator",
    "root",
    "system",
    "sistema",
    "support",
    "suporte",
    "staff",
    "moderator",
    "mod",
    "bahazar",
    "api",
    "null",
    # Rota literal `friends/requests/`: o perfil de um usuário com esse nome ficaria inalcançável.
    "requests",
]
HEADLESS_ONLY = True
HEADLESS_CLIENTS = ("browser",)

FRONTEND_URL = os.environ.get("FRONTEND_URL", "http://localhost:5173")
HEADLESS_FRONTEND_URLS = {
    "account_confirm_email": FRONTEND_URL + "/account/verify-email/{key}",
    "account_reset_password": FRONTEND_URL + "/account/password/reset",
    "account_reset_password_from_key": FRONTEND_URL + "/account/password/reset/key/{key}",
    "account_signup": FRONTEND_URL + "/account/signup",
}

# Negar por omissão (SEGURANCA §3): toda view exige autenticação, salvo declaração explícita.
# Só sessão (com CSRF): nada de BasicAuthentication nem token em cabeçalho.
REST_FRAMEWORK = {
    # Sessão + CSRF + conferência de QUEM A TELA DIZ que está logado (b1a1, core/authentication.py).
    "DEFAULT_AUTHENTICATION_CLASSES": [
        "apps.core.authentication.ExpectedUserSessionAuthentication"
    ],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated"],
    # Erros do DRF (JSON quebrado, página inválida, CSRF, 405, 429...) saem como `{code, message}`.
    "EXCEPTION_HANDLER": "apps.core.exceptions.api_exception_handler",
    # Só vale em view com `throttle_classes = [ScopedRateThrottle]` (ou `LockedScopedRateThrottle`,
    # nos escopos que passam pela trava; ver `apps/core/throttling.py`) e `throttle_scope`.
    # O limite mora no cache do Django: em produção, o cache em banco (ver prod.py).
    "DEFAULT_THROTTLE_RATES": {
        "invite_redeem": "10/min",
        "market_listing_create": "30/min",
        "market_listing_cancel": "60/min",
        "market_listing_buy": "30/min",  # hipótese, sem fonte
        "market_listing_read": "120/min",  # lista e detalhe da vitrine; hipótese, sem fonte
        "case_read": "120/min",  # lista e detalhe da vitrine de caixas; hipótese, sem fonte
        "case_open": "30/min",  # POST /cases/{id}/open/; hipótese, sem fonte (o saldo limita)
        "catalog_read": "120/min",  # lista, detalhe e facetas do catálogo; hipótese, sem fonte
        "battle_read": "120/min",  # GET /battles/{id}/; hipótese, sem fonte
        # POST /battles/ (criar) e {id}/join, leave e cancel dividem o balde; hipótese, sem fonte
        "battle_write": "30/min",
        # POST {id}/start: cobra e sorteia, e o saldo do outro jogador pode ser sondado por ele
        # (ADR 0024, S-3), então o teto é menor; hipótese, sem fonte (assumida pelo coordenador)
        "battle_start": "10/min",
        "wallet_read": "120/min",  # GET /wallet/transactions/ (extrato); hipótese, sem fonte
        "trade_create": "30/min",  # POST /trades/; hipótese, sem fonte
        "trade_resolve": "60/min",  # accept, decline e cancel dividem o balde; hipótese, sem fonte
        "friend_request": "10/min",  # POST de pedido de amizade (trava o alvo); hipótese, sem fonte
        # POST de aceitar: com o teto de amigos estourado trava o par e o pedido segue pendente,
        # então repetir é um laço em série (a rajada simultânea passa: throttle simples);
        # recusar e cancelar apagam a linha. Hipótese, sem fonte
        "friend_accept": "30/min",
        "friend_block": "30/min",  # POST de bloquear (cancela ofertas do par); hipótese, sem fonte
        "friend_unblock": "30/min",  # DELETE do bloqueio; hipótese, sem fonte
        "friend_remove": "30/min",  # DELETE da amizade (cancela ofertas); hipótese, sem fonte
    },
}
