from fastapi import APIRouter

from app.api.v1 import (
    account_claims,
    ai_canvas,
    agent,
    assistant,
    backup,
    config,
    conversations,
    courses,
    feedback,
    forest,
    forest_imports,
    generation,
    identity,
    jobs,
    knowledge,
    materials,
    notebook,
    quiz,
    terms,
    user_account,
    user_admin,
)

router = APIRouter()
for module in (config, courses, materials, jobs, knowledge, notebook, generation, assistant, conversations, agent, feedback, backup, terms, forest, forest_imports, quiz, identity, account_claims, user_admin, user_account, ai_canvas):
    router.include_router(module.router)
router.include_router(user_admin.internal_router)
