// ETH DCA Bot for Supabase Edge Functions (Deno Runtime)
// Strategi: DCA pada harga turun, TP 0.5%

const INDODAX_API_URL = 'https://indodax.com/tapi/';

// Konfigurasi DCA Levels (dalam % penurunan dari harga entry)
const DCA_LEVELS = [1.30, 2.99, 5.19, 8.04, 11.76, 16.58];

// Konfigurasi DCA Amounts (dalam % dari modal awal - sesuaikan jika perlu)
const DCA_AMOUNTS = [6.50, 8.45, 10.99, 14.28, 18.56, 24.13];

// Konfigurasi Lain
const CONFIG = {
  ENTRY_PERCENTAGE: 5.0,    // 5% dari total modal untuk entry awal
  TP_PERCENTAGE: 0.5,      // Take profit 0.5%
  COIN: 'eth',             // Coin yang di-trade
  PAIR: 'eth_idr',         // Pair trading
  IDR_OR_BTC: 'idr',       // Menggunakan IDR
  MIN_IDR_FOR_TRADE: 50000, // Minimal IDR untuk trading
};

// Interface untuk database state
interface DcaState {
  id: number;
  has_position: boolean;
  entry_price: number | null;
  entry_amount: number | null;
  dca_level: number;
  average_price: number | null;
  total_invested: number;
  created_at: string;
  updated_at: string;
}

// Fungsi untuk generate HMAC signature (Deno Web Crypto API)
async function hmacSha512(secret: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-512' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return Array.from(new Uint8Array(signature))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

// Fungsi untuk membuat request ke Indodax API
async function indodaxRequest(
  key: string,
  secret: string,
  method: string,
  params: Record<string, string> = {}
): Promise<any> {
  const nonce = Date.now() * 1000000;
  const payload = new URLSearchParams({
    method,
    nonce: nonce.toString(),
    ...params,
  }).toString();

  const sign = await hmacSha512(secret, payload);

  const response = await fetch(INDODAX_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Sign': sign,
      'Key': key,
    },
    body: payload,
  });

  const data = await response.json();
  
  if (data.success === 0 && data.error) {
    throw new Error(`Indodax API Error: ${data.error}`);
  }
  
  return data;
}

// Fungsi untuk mendapatkan harga ETH
async function getEthPrice(key: string, secret: string): Promise<{ buy: number; sell: number }> {
  const response = await fetch('https://indodax.com/api/eth/ticker');
  const data = await response.json();
  
  return {
    buy: parseFloat(data.ticker.buy),
    sell: parseFloat(data.ticker.sell),
  };
}

// Fungsi untuk mendapatkan info saldo
async function getBalance(key: string, secret: string): Promise<{ idr: number; eth: number }> {
  const data = await indodaxRequest(key, secret, 'getInfo');
  
  const balances = data.return?.balance || {};
  
  return {
    idr: parseFloat(balances.idr?.available || '0'),
    eth: parseFloat(balances.eth?.available || '0'),
  };
}

// Fungsi untuk melihat open orders
async function getOpenOrders(key: string, secret: string, pair: string = CONFIG.PAIR): Promise<any[]> {
  const data = await indodaxRequest(key, secret, 'openOrders', { pair });
  return data.return?.orders || [];
}

// Fungsi untuk order buy
async function tradeBuy(
  key: string,
  secret: string,
  price: number,
  amount: number,
  pair: string = CONFIG.PAIR
): Promise<any> {
  return indodaxRequest(key, secret, 'trade', {
    pair,
    type: 'buy',
    price: price.toString(),
    idr: amount.toString(),
  });
}

// Fungsi untuk order sell
async function tradeSell(
  key: string,
  secret: string,
  price: number,
  amount: number,
  pair: string = CONFIG.PAIR
): Promise<any> {
  return indodaxRequest(key, secret, 'trade', {
    pair,
    type: 'sell',
    price: price.toString(),
    [CONFIG.COIN]: amount.toString(),
  });
}

// Fungsi untuk cancel order
async function cancelOrder(
  key: string,
  secret: string,
  orderId: string,
  orderType: 'buy' | 'sell',
  pair: string = CONFIG.PAIR
): Promise<any> {
  return indodaxRequest(key, secret, 'cancelOrder', {
    pair,
    order_id: orderId,
    type: orderType,
  });
}

// Fungsi utama DCA Bot
export default async function handler(req: Request): Promise<Response> {
  // CORS headers
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info,apikey, content-type',
    'Access-Control-Allow-Methods': 'POST',
  };

  // Handle GET request - untuk health check
  if (req.method === 'GET') {
    return new Response(
      JSON.stringify({ status: 'ok', message: 'ETH DCA Bot is running' }),
      { headers: { ...headers, 'Content-Type': 'application/json' } }
    );
  }

  try {
    // Get API credentials from environment
    const apiKey = Deno.env.get('INDODAX_API_KEY');
    const apiSecret = Deno.env.get('INDODAX_API_SECRET');
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_KEY');

    if (!apiKey || !apiSecret) {
      return new Response(
        JSON.stringify({ success: false, error: 'API credentials not configured' }),
        { status: 400, headers: { ...headers, 'Content-Type': 'application/json' } }
      );
    }

    if (!supabaseUrl || !supabaseKey) {
      return new Response(
        JSON.stringify({ success: false, error: 'Supabase credentials not configured' }),
        { status: 400, headers: { ...headers, 'Content-Type': 'application/json' } }
      );
    }

    // Get current ETH price
    const priceData = await getEthPrice(apiKey, apiSecret);
    const currentBuy = priceData.buy;
    const currentSell = priceData.sell;

    // Get balance
    const balance = await getBalance(apiKey, apiSecret);
    console.log('Balance:', JSON.stringify(balance));

    // Get or create state from database
    let state: DcaState | null = null;
    
    const stateResponse = await fetch(`${supabaseUrl}/rest/v1/dca_state?select=*&limit=1`, {
      headers: {
        'apikey': supabaseKey,
        'Authorization': `Bearer ${supabaseKey}`,
      },
    });
    
    const states: DcaState[] = await stateResponse.json();
    
    if (states.length > 0) {
      state = states[0];
    }

    // Jika tidak ada posisi, cek apakah cukup modal untuk entry
    if (!state || !state.has_position) {
      // Hitung modal (100% modal yang disiapkan)
      const totalCapital = balance.idr;
      const entryAmount = totalCapital * (CONFIG.ENTRY_PERCENTAGE / 100);
      
      // Minimal modal untuk entry (misal 100000 IDR)
      if (entryAmount < 100000) {
        return new Response(
          JSON.stringify({
            success: false,
            message: 'Insufficient balance for entry',
            balance: balance.idr,
            required: 100000,
          }),
          { headers: { ...headers, 'Content-Type': 'application/json' } }
        );
      }

      // Execute entry buy order
      console.log(`Executing entry at price ${currentSell}`);
      const orderResult = await tradeBuy(apiKey, apiSecret, currentSell, entryAmount);
      
      if (orderResult.success === '1') {
        // Save state
        const newState = {
          has_position: true,
          entry_price: currentSell,
          entry_amount: entryAmount,
          dca_level: 0,
          average_price: currentSell,
          total_invested: entryAmount,
          updated_at: new Date().toISOString(),
        };

        if (state) {
          // Update existing state
          await fetch(`${supabaseUrl}/rest/v1/dca_state?id=eq.${state.id}`, {
            method: 'PATCH',
            headers: {
              'apikey': supabaseKey,
              'Authorization': `Bearer ${supabaseKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(newState),
          });
        } else {
          // Create new state
          await fetch(`${supabaseUrl}/rest/v1/dca_state`, {
            method: 'POST',
            headers: {
              'apikey': supabaseKey,
              'Authorization': `Bearer ${supabaseKey}`,
              'Content-Type': 'application/json',
              'Prefer': 'return=minimal',
            },
            body: JSON.stringify({
              ...newState,
              created_at: new Date().toISOString(),
            }),
          });
        }

        return new Response(
          JSON.stringify({
            success: true,
            action: 'ENTRY',
            price: currentSell,
            amount: entryAmount,
            message: `Entry executed at ${currentSell} IDR`,
          }),
          { headers: { ...headers, 'Content-Type': 'application/json' } }
        );
      }

      return new Response(
        JSON.stringify({
          success: false,
          error: 'Failed to execute entry',
          details: orderResult,
        }),
        { headers: { ...headers, 'Content-Type': 'application/json' } }
      );
    }

    // Ada posisi, cek apakah perlu DCA atau TP
    const entryPrice = state!.entry_price!;
    const averagePrice = state!.average_price!;
    const dcaLevel = state!.dca_level;
    const totalInvested = state!.total_invested;

    // Hitung persentase penurunan dari entry
    const priceDropPercent = ((entryPrice - currentBuy) / entryPrice) * 100;
    console.log(`Price drop from entry: ${priceDropPercent.toFixed(2)}%`);

    // Cek apakah sudah bisa TP (harga naik 0.5% dari average)
    const tpPrice = averagePrice * (1 + CONFIG.TP_PERCENTAGE / 100);
    
    if (currentSell >= tpPrice) {
      // Execute Take Profit
      console.log(`Take Profit at ${currentSell}`);
      const ethBalance = balance.eth;
      
      if (ethBalance > 0) {
        const tpResult = await tradeSell(apiKey, apiSecret, currentSell, ethBalance);
        
        if (tpResult.success === '1') {
          const profit = (currentSell * ethBalance) - totalInvested;
          
          // Reset state
          await fetch(`${supabaseUrl}/rest/v1/dca_state?id=eq.${state!.id}`, {
            method: 'PATCH',
            headers: {
              'apikey': supabaseKey,
              'Authorization': `Bearer ${supabaseKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              has_position: false,
              entry_price: null,
              entry_amount: null,
              dca_level: 0,
              average_price: null,
              total_invested: 0,
              updated_at: new Date().toISOString(),
            }),
          });

          return new Response(
            JSON.stringify({
              success: true,
              action: 'TAKE_PROFIT',
              price: currentSell,
              amount: ethBalance,
              profit: profit,
              message: `TP executed at ${currentSell}, profit: ${profit} IDR`,
            }),
            { headers: { ...headers, 'Content-Type': 'application/json' } }
          );
        }
      }
    }

    // Cek apakah perlu DCA di level berikutnya
    if (dcaLevel < DCA_LEVELS.length) {
      const targetDropPercent = DCA_LEVELS[dcaLevel];
      
      if (priceDropPercent >= targetDropPercent) {
        // Execute DCA
        const totalCapital = balance.idr + totalInvested;
        const dcaAmountPercent = DCA_AMOUNTS[dcaLevel] / 100;
        const dcaAmount = totalCapital * dcaAmountPercent;

        console.log(`Executing DCA Level ${dcaLevel + 1} at ${currentBuy}`);

        if (balance.idr >= dcaAmount && dcaAmount > 10000) {
          const dcaResult = await tradeBuy(apiKey, apiSecret, currentBuy, dcaAmount);
          
          if (dcaResult.success === '1') {
            // Calculate new average price
            const previousEth = (state!.entry_amount || 0) / averagePrice;
            const newEth = dcaAmount / currentBuy;
            const newTotalEth = previousEth + newEth;
            const newAveragePrice = (totalInvested + dcaAmount) / newTotalEth;
            const newTotalInvested = totalInvested + dcaAmount;

            // Update state
            await fetch(`${supabaseUrl}/rest/v1/dca_state?id=eq.${state!.id}`, {
              method: 'PATCH',
              headers: {
                'apikey': supabaseKey,
                'Authorization': `Bearer ${supabaseKey}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                dca_level: dcaLevel + 1,
                average_price: newAveragePrice,
                total_invested: newTotalInvested,
                updated_at: new Date().toISOString(),
              }),
            });

            return new Response(
              JSON.stringify({
                success: true,
                action: 'DCA',
                level: dcaLevel + 1,
                price: currentBuy,
                amount: dcaAmount,
                average_price: newAveragePrice,
                message: `DCA Level ${dcaLevel + 1} executed at ${currentBuy}`,
              }),
              { headers: { ...headers, 'Content-Type': 'application/json' } }
            );
          }
        }
      }
    }

    // Tidak ada aksi, monitoring saja
    return new Response(
      JSON.stringify({
        success: true,
        action: 'HOLD',
        entry_price: entryPrice,
        current_price: currentBuy,
        price_drop_percent: priceDropPercent.toFixed(2),
        dca_level: dcaLevel,
        next_dca_level: dcaLevel < DCA_LEVELS.length ? DCA_LEVELS[dcaLevel] : 'MAX',
        average_price: averagePrice,
        tp_price: tpPrice,
        message: 'Monitoring...',
      }),
      { headers: { ...headers, 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    console.error('Error:', error);
    return new Response(
      JSON.stringify({
        success: false,
        error: error.message || 'Unknown error',
      }),
      { status: 500, headers: { ...headers, 'Content-Type': 'application/json' } }
    );
  }
}