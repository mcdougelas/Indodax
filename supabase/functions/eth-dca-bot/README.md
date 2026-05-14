# ETH DCA Bot Configuration Guide

## 📋 Strategi DCA

```
Entry: 5% dari total modal
DCA Levels (penurunan harga dari entry):
  Level 1: -1.30%
  Level 2: -2.99%  
  Level 3: -5.19%
  Level 4: -8.04%
  Level 5: -11.76%
  Level 6: -16.58%

DCA Amounts (% dari modal):
  Level 1: 6.50%
  Level 2: 8.45%
  Level 3: 10.99%
  Level 4: 14.28%
  Level 5: 18.56%
  Level 6: 24.13%

Take Profit: +0.5% dari average price
```

## 🔧 Setup Supabase

### 1. Setup Database

Copy & run `database.sql` di Supabase SQL Editor:

```sql
-- Buka SQL Editor di supabase.com/dashboard
-- Pilih project kamu
-- Klik "SQL Editor"
-- Copy isi database.sql
-- Run
```

### 2. Setup Environment Variables

Buka Supabase Dashboard → Settings → Edge Functions:

```
INDODAX_API_KEY     = your_indodax_api_key
INDODAX_API_SECRET = your_indodax_api_secret
```

### 3. Deploy Edge Function

```bash
# Install Supabase CLI jika belum ada
npm install -g supabase

# Login
supabase login

# Initialize (jika belum)
cd supabase
supabase init

# Deploy function
supabase functions deploy eth-dca-bot
```

### 4. Setup Schedule (pg_cron)

Di SQL Editor, run:

```sql
-- Enable pg_cron extension
CREATE EXTENSION IF NOT EXISTS pg_cron;

-- Setup schedule setiap 15 menit
SELECT cron.schedule(
    'eth-dca-bot',
    '*/15 * * * *',
    $$SELECT net.http_request(
        'https://your-project.supabase.co/functions/v1/eth-dca-bot',
        method=>'POST'
    )
    $$
);

-- Atau gunakan PostgreSQL function:
CREATE OR REPLACE FUNCTION run_eth_dca_bot()
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    -- Call edge function via http
    PERFORM supabase.invoke_function('eth-dca-bot');
END;
$$;

-- Schedule it
SELECT cron.schedule(
    'eth-dca-bot',
    '*/15 * * * *',
    $$SELECT run_eth_dca_bot()$$
);
```

## 🔐 Cara Mendapatkan API Key Indodax

1. Login ke https://indodax.com
2. Ke menu "Profile" → "Security" → "API Keys"
3. Buat API Key baru dengan permission:
   - Trade (Buy/Sell)
   - Wallet Info
4. Simpan API Key dan Secret dengan aman

## ⚠️ Warning

1. **Jangan pernah share API Secret** - Simpan di environment variables saja
2. **Start dengan modal kecil** untuk testing dulu
3. **Monitoring** selalu hasil trading via Supabase dashboard
4. Bot ini berjalan terus - pastikan saldo cukup untuk DCA

## 📊 Monitoring

Cek status bot:
```sql
-- Lihat state terkini
SELECT * FROM dca_state ORDER BY id DESC LIMIT 1;

-- Lihat history trading
SELECT * FROM trading_logs ORDER BY created_at DESC LIMIT 20;
```

## 🧪 Testing

Test fungsi bot secara manual:
```bash
curl -X POST 'https://your-project.supabase.co/functions/v1/eth-dca-bot' \
  -H 'Content-Type: application/json'
```

Response example:
```json
{
  "success": true,
  "action": "HOLD",
  "entry_price": 25000000,
  "current_price": 24800000,
  "price_drop_percent": "0.80",
  "dca_level": 0,
  "next_dca_level": 1.30,
  "average_price": 25000000,
  "tp_price": 25125000,
  "message": "Monitoring..."
}
```

## 📁 Struktur File

```
eth-dca-bot/
├── index.ts        # Main bot logic
├── database.sql   # DB schema
└── README.md      # Dokumentasi ini
```