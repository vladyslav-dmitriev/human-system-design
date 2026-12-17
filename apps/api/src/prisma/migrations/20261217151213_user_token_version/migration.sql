-- AlterTable
ALTER TABLE "User" ADD COLUMN     "tokenVersion" INTEGER NOT NULL DEFAULT 0;

-- Смена роли отзывает сессии: роль лежит в JWT, и без отзыва пониженный пользователь
-- сохранял бы старые права до конца сессии. Триггер срабатывает при любом UPDATE роли,
-- в том числе руками через psql или pgAdmin, а не только из кода api.
CREATE FUNCTION "user_bump_token_version_on_role_change"() RETURNS trigger AS $$
BEGIN
  NEW."tokenVersion" := OLD."tokenVersion" + 1;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "user_role_change_revokes_sessions"
  BEFORE UPDATE OF "role" ON "User"
  FOR EACH ROW
  WHEN (OLD."role" IS DISTINCT FROM NEW."role")
  EXECUTE FUNCTION "user_bump_token_version_on_role_change"();
