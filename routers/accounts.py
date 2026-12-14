"""Administrator access to local dashboard accounts."""
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field, SecretStr, field_validator
from email_validator import validate_email

from schemas import UserRBACContext, UserRole
from security import SESSION_COOKIE, require_role, require_session_request
from services.accounts import DEFAULT_ACCOUNTS, SESSION_TTL, end_session, list_accounts, save_account, start_session

router = APIRouter(dependencies=[Depends(require_role(UserRole.INFRA_ADMIN))])
session_router = APIRouter()


class SessionLogin(BaseModel):
    email: str = Field(max_length=254)
    password: SecretStr


@session_router.post("/session", dependencies=[Depends(require_session_request)])
def login(config: SessionLogin, request: Request, response: Response):
    email = config.email.strip().lower()
    session = start_session(email, config.password.get_secret_value(), request.cookies.get(SESSION_COOKIE))
    if session is None:
        raise HTTPException(401, "E-mail ou senha inválidos")
    token, role = session
    response.set_cookie(SESSION_COOKIE, token, max_age=SESSION_TTL, secure=True, httponly=True, samesite="strict")
    response.headers["Cache-Control"] = "no-store"
    return {"email": email, "role": role}


@session_router.delete("/session", status_code=204, dependencies=[Depends(require_session_request)])
def logout(request: Request, response: Response):
    if token := request.cookies.get(SESSION_COOKIE):
        end_session(token)
    response.delete_cookie(SESSION_COOKIE, secure=True, httponly=True, samesite="strict")
    response.headers["Cache-Control"] = "no-store"


class AccountInput(BaseModel):
    email: str = Field(max_length=254)
    role: UserRole
    password: SecretStr | None = None

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value):
        email = value.strip().lower()
        if email in dict(DEFAULT_ACCOUNTS):
            return email
        return validate_email(email, check_deliverability=False).normalized


@router.get("/accounts")
def get_accounts():
    return list_accounts()


@router.post("/accounts", status_code=201)
def create_account(config: AccountInput, admin: UserRBACContext = Depends(require_role(UserRole.INFRA_ADMIN))):
    return write_account(config, admin)


@router.put("/accounts/{original}")
def update_account(original: str, config: AccountInput,
                   admin: UserRBACContext = Depends(require_role(UserRole.INFRA_ADMIN))):
    return write_account(config, admin, original)


def write_account(config: AccountInput, admin: UserRBACContext, original: str | None = None):
    password = config.password.get_secret_value() if config.password is not None else None
    if password is not None and not 8 <= len(password) <= 256:
        raise HTTPException(422, "A senha deve ter entre 8 e 256 caracteres")
    try:
        return save_account(config.email, config.role, password, admin.user_id, original)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
