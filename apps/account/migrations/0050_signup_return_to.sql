-- 新規登録を始めた画面（連携先へのSSOやMCPの連携画面など）へ、登録を終えたあとに戻るための移動先。
ALTER TABLE signup_requests ADD COLUMN return_to TEXT;
