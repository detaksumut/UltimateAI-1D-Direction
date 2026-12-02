//+------------------------------------------------------------------+
//|                                             JINI_MT5_Bridge.mq5  |
//|  XM MT5 -> JINI Market Data + Account Relay (READ-ONLY)          |
//|                                                                  |
//|  Pushes to: POST /api/bridge/mt5-push                            |
//|  - bid / ask / spread / tick timestamp                           |
//|  - OHLC M1, M5, M15, M30, H1, H4, D1 with OPEN/CLOSED state      |
//|  - tick volume always, real volume only when explicitly enabled  |
//|  - market depth (DOM) only when the XM feed actually provides it |
//|                                                                  |
//|  Pushes to: POST /api/bridge/mt5-account (Stage C1)              |
//|  - account info (login, server, demo mode, balance, equity, ...) |
//|  - ALL open positions in the terminal (ticket/identifier/magic)  |
//|                                                                  |
//|  MULTI-SYMBOL NOTE:                                              |
//|  Tick/OHLC use _Symbol of the chart this EA is attached to. Run  |
//|  one instance per traded chart (e.g. GOLD and BTCUSD). The       |
//|  account snapshot is account-wide and sent by every instance.    |
//|                                                                  |
//|  DATA INTEGRITY:                                                 |
//|  This EA NEVER fabricates aggressor BUY/SELL volume, order book  |
//|  data, or commission. If the broker does not expose it, it is    |
//|  omitted/null and the server reports it as UNAVAILABLE.         |
//|  No OrderSend/OrderModify/OrderClose exists in this EA.          |
//+------------------------------------------------------------------+
#property copyright "UltimateAI JINI"
#property link      ""
#property version   "1.00"
#property description "XM MT5 data relay for JINI market data bridge"

input string InpServerUrl            = "http://127.0.0.1:3000/api/bridge/mt5-push";
input string InpAccountPushUrl       = "http://127.0.0.1:3000/api/bridge/mt5-account"; // Stage C1 read-only snapshot
input string InpAuthToken            = "";          // Must match JINI_MT5_BRIDGE_TOKEN when set
input string InpSourceSymbolOverride = "";          // Optional: send a different symbol label
input int    InpTickPushIntervalSec  = 2;           // Tick heartbeat interval (seconds)
input int    InpCandlePushIntervalSec= 10;          // OHLC push interval (seconds)
input int    InpCandleHistoryBars    = 120;         // Bars per timeframe per push
input int    InpAccountPushIntervalSec = 5;         // Account/positions snapshot interval (seconds)
input bool   InpEnableDepth          = true;        // Send DOM only if available
input bool   InpSendRealVolume       = false;       // Send real_volume only if broker provides it

ENUM_TIMEFRAMES g_timeframes[7] = {PERIOD_M1, PERIOD_M5, PERIOD_M15, PERIOD_M30, PERIOD_H1, PERIOD_H4, PERIOD_D1};
string          g_timeframeNames[7] = {"M1", "M5", "M15", "M30", "H1", "H4", "D1"};

datetime g_lastCandlePush = 0;
datetime g_lastAccountPush = 0;
bool     g_webRequestWarned = false;
bool     g_accountRequestWarned = false;

//+------------------------------------------------------------------+
int OnInit()
{
   if(InpTickPushIntervalSec < 1)
   {
      Print("JINI MT5 Bridge: InpTickPushIntervalSec must be >= 1");
      return(INIT_PARAMETERS_INCORRECT);
   }
   if(InpCandleHistoryBars < 10 || InpCandleHistoryBars > 2000)
   {
      Print("JINI MT5 Bridge: InpCandleHistoryBars must be between 10 and 2000");
      return(INIT_PARAMETERS_INCORRECT);
   }
   if(InpAccountPushIntervalSec < 1)
   {
      Print("JINI MT5 Bridge: InpAccountPushIntervalSec must be >= 1");
      return(INIT_PARAMETERS_INCORRECT);
   }

   g_lastCandlePush = 0;
   g_lastAccountPush = 0;
   EventSetTimer(InpTickPushIntervalSec);
   Print("JINI MT5 Bridge initialized: symbol=", _Symbol,
         " -> ", InpServerUrl,
         " account -> ", InpAccountPushUrl,
         " tickInterval=", InpTickPushIntervalSec, "s candleInterval=", InpCandlePushIntervalSec,
         "s accountInterval=", InpAccountPushIntervalSec, "s");
   return(INIT_SUCCEEDED);
}

//+------------------------------------------------------------------+
void OnDeinit(const int reason)
{
   EventKillTimer();
}

//+------------------------------------------------------------------+
void OnTimer()
{
   datetime now = TimeTradeServer();
   bool includeCandles = (g_lastCandlePush == 0) || ((now - g_lastCandlePush) >= InpCandlePushIntervalSec);
   SendSnapshot(includeCandles);

   bool includeAccount = (g_lastAccountPush == 0) || ((now - g_lastAccountPush) >= InpAccountPushIntervalSec);
   if(includeAccount)
   {
      string accountPayload;
      if(BuildAccountPayload(accountPayload))
      {
         int status = SendJsonTo(InpAccountPushUrl, accountPayload, true);
         if(status != -1)
            g_lastAccountPush = now;
         if(status != 200 && status != -1)
            Print("JINI MT5 Bridge: account push rejected HTTP ", status);
      }
   }
}

//+------------------------------------------------------------------+
string EscapeJson(const string value)
{
   string out = value;
   StringReplace(out, "\\", "\\\\");
   StringReplace(out, "\"", "\\\"");
   StringReplace(out, "\r", " ");
   StringReplace(out, "\n", " ");
   StringReplace(out, "\t", " ");
   return out;
}

//+------------------------------------------------------------------+
string JsonString(const string value)
{
   return "\"" + EscapeJson(value) + "\"";
}

//+------------------------------------------------------------------+
string JsonPrice(const double value, const int digits)
{
   return DoubleToString(value, digits);
}

//+------------------------------------------------------------------+
string SymbolLabel()
{
   if(StringLen(InpSourceSymbolOverride) > 0)
      return InpSourceSymbolOverride;
   return _Symbol;
}

//+------------------------------------------------------------------+
bool BuildDepth(string &depthJson)
{
   depthJson = "";
   if(!InpEnableDepth)
      return false;

   MqlBookInfo book[];
   int count = MarketBookGet(_Symbol, book);
   if(count <= 0)
      return false;

   double bidQty = 0.0, askQty = 0.0;
   double topBid = 0.0, topAsk = 0.0;

   for(int i = 0; i < count; i++)
   {
      if(book[i].type == BOOK_TYPE_SELL)
      {
         askQty += book[i].volume;
         if(topAsk == 0.0 || book[i].price < topAsk)
            topAsk = book[i].price;
      }
      else if(book[i].type == BOOK_TYPE_BUY)
      {
         bidQty += book[i].volume;
         if(book[i].price > topBid)
            topBid = book[i].price;
      }
   }

   if(bidQty <= 0.0 && askQty <= 0.0)
      return false;

   int digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   depthJson = "{\"available\":true,\"totalBidQty\":" + DoubleToString(bidQty, 2) +
               ",\"totalAskQty\":" + DoubleToString(askQty, 2) +
               ",\"topBidPrice\":" + JsonPrice(topBid, digits) +
               ",\"topAskPrice\":" + JsonPrice(topAsk, digits) + "}";
   return true;
}

//+------------------------------------------------------------------+
bool BuildCandles(string &candlesJson)
{
   candlesJson = "[";
   bool first = true;
   int digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   datetime serverNow = TimeTradeServer();

   for(int t = 0; t < 7; t++)
   {
      MqlRates rates[];
      int copied = CopyRates(_Symbol, g_timeframes[t], 0, InpCandleHistoryBars, rates);
      if(copied <= 0)
         continue;

      // Oldest first so the server can upsert deterministically.
      for(int i = copied - 1; i >= 0; i--)
      {
         long barTime = (long)rates[i].time;
         long barClose = barTime + PeriodSeconds(g_timeframes[t]);
         bool closed = (barClose <= (long)serverNow);

         if(!first)
            candlesJson += ",";
         first = false;

         candlesJson += "{\"timeframe\":\"" + g_timeframeNames[t] + "\"";
         candlesJson += ",\"time\":" + IntegerToString(barTime);
         candlesJson += ",\"open\":" + JsonPrice(rates[i].open, digits);
         candlesJson += ",\"high\":" + JsonPrice(rates[i].high, digits);
         candlesJson += ",\"low\":" + JsonPrice(rates[i].low, digits);
         candlesJson += ",\"close\":" + JsonPrice(rates[i].close, digits);
         candlesJson += ",\"tickVolume\":" + IntegerToString((long)rates[i].tick_volume);
         if(InpSendRealVolume)
            candlesJson += ",\"realVolume\":" + IntegerToString((long)rates[i].real_volume);
         candlesJson += ",\"state\":\"" + (closed ? "CLOSED" : "OPEN") + "\"}";
      }
   }

   candlesJson += "]";
   return (!first);
}

//+------------------------------------------------------------------+
string JsonBool(const bool value)
{
   return (value ? "true" : "false");
}

//+------------------------------------------------------------------+
string TradeModeLabel()
{
   long mode = AccountInfoInteger(ACCOUNT_TRADE_MODE);
   if(mode == ACCOUNT_TRADE_MODE_DEMO)
      return "DEMO";
   if(mode == ACCOUNT_TRADE_MODE_CONTEST)
      return "CONTEST";
   if(mode == ACCOUNT_TRADE_MODE_REAL)
      return "REAL";
   return "UNKNOWN";
}

//+------------------------------------------------------------------+
//| Stage C1 READ-ONLY account/position snapshot.                    |
//| No trade function is called here. Positions are read with         |
//| PositionGetTicket/PositionGet* only.                              |
//+------------------------------------------------------------------+
bool BuildAccountPayload(string &payload)
{
   long login = AccountInfoInteger(ACCOUNT_LOGIN);
   string server = AccountInfoString(ACCOUNT_SERVER);
   if(login <= 0 || StringLen(server) == 0)
      return false;

   datetime serverNow = TimeTradeServer();
   datetime gmtNow = TimeGMT();
   long offsetSec = (long)serverNow - (long)gmtNow;

   payload = "{";
   payload += "\"account\":{";
   payload += "\"login\":" + IntegerToString(login);
   payload += ",\"server\":" + JsonString(server);
   payload += ",\"company\":" + JsonString(AccountInfoString(ACCOUNT_COMPANY));
   payload += ",\"isDemo\":" + JsonBool(AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_DEMO);
   payload += ",\"tradeMode\":" + JsonString(TradeModeLabel());
   payload += ",\"currency\":" + JsonString(AccountInfoString(ACCOUNT_CURRENCY));
   payload += ",\"balance\":" + DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE), 8);
   payload += ",\"equity\":" + DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY), 8);
   payload += ",\"margin\":" + DoubleToString(AccountInfoDouble(ACCOUNT_MARGIN), 8);
   payload += ",\"freeMargin\":" + DoubleToString(AccountInfoDouble(ACCOUNT_MARGIN_FREE), 8);
   payload += ",\"marginLevelPct\":" + DoubleToString(AccountInfoDouble(ACCOUNT_MARGIN_LEVEL), 8);
   payload += ",\"leverage\":" + IntegerToString(AccountInfoInteger(ACCOUNT_LEVERAGE));
   payload += ",\"tradeAllowed\":" + JsonBool(AccountInfoInteger(ACCOUNT_TRADE_ALLOWED) != 0);
   payload += ",\"expertTradingAllowed\":" + JsonBool(AccountInfoInteger(ACCOUNT_TRADE_EXPERT) != 0);
   payload += "}";

   payload += ",\"serverTime\":" + IntegerToString((long)serverNow);
   payload += ",\"utcTime\":" + IntegerToString((long)gmtNow);
   payload += ",\"serverUtcOffsetSec\":" + IntegerToString(offsetSec);
   payload += ",\"sourceName\":" + JsonString("XM MT5 " + AccountInfoString(ACCOUNT_COMPANY));
   payload += ",\"bridgeVersion\":" + JsonString("jini-bridge-ea/1.1");

   payload += ",\"positions\":[";
   bool first = true;
   int total = PositionsTotal();
   for(int i = 0; i < total; i++)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0)
         continue;

      string symbol = PositionGetString(POSITION_SYMBOL);
      int digits = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);
      if(digits <= 0)
         digits = (int)_Digits;

      long type = PositionGetInteger(POSITION_TYPE);
      string side = (type == POSITION_TYPE_BUY) ? "BUY" : "SELL";

      if(!first)
         payload += ",";
      first = false;

      payload += "{";
      payload += "\"accountLogin\":" + IntegerToString(login);
      payload += ",\"accountServer\":" + JsonString(server);
      payload += ",\"ticket\":" + IntegerToString((long)ticket);
      payload += ",\"identifier\":" + IntegerToString(PositionGetInteger(POSITION_IDENTIFIER));
      payload += ",\"symbol\":" + JsonString(symbol);
      payload += ",\"side\":" + JsonString(side);
      payload += ",\"volume\":" + DoubleToString(PositionGetDouble(POSITION_VOLUME), 8);
      payload += ",\"entryPrice\":" + DoubleToString(PositionGetDouble(POSITION_PRICE_OPEN), digits);
      payload += ",\"currentPrice\":" + DoubleToString(PositionGetDouble(POSITION_PRICE_CURRENT), digits);
      payload += ",\"stopLoss\":" + DoubleToString(PositionGetDouble(POSITION_SL), digits);
      payload += ",\"takeProfit\":" + DoubleToString(PositionGetDouble(POSITION_TP), digits);
      payload += ",\"floatingProfit\":" + DoubleToString(PositionGetDouble(POSITION_PROFIT), 8);
      payload += ",\"swap\":" + DoubleToString(PositionGetDouble(POSITION_SWAP), 8);
      // MT5 has no per-position commission field. Sending null (not 0) keeps
      // JINI honest: summary commission is UNAVAILABLE instead of a fake zero.
      payload += ",\"commission\":null";
      payload += ",\"openTime\":" + IntegerToString(PositionGetInteger(POSITION_TIME));
      payload += ",\"magicNumber\":" + IntegerToString(PositionGetInteger(POSITION_MAGIC));
      payload += ",\"comment\":" + JsonString(PositionGetString(POSITION_COMMENT));
      payload += "}";
   }
   payload += "]}";
   return true;
}

//+------------------------------------------------------------------+
void SendSnapshot(const bool includeCandles)
{
   MqlTick tick;
   if(!SymbolInfoTick(_Symbol, tick))
   {
      Print("JINI MT5 Bridge: SymbolInfoTick failed, err=", GetLastError());
      return;
   }

   double bid = tick.bid;
   double ask = tick.ask;
   double spread = ask - bid;
   if(spread < 0.0)
      spread = 0.0;

   int digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   datetime serverNow = TimeTradeServer();
   datetime gmtNow = TimeGMT();
   long offsetSec = (long)serverNow - (long)gmtNow;

   string payload = "{";
   payload += "\"instrument\":" + JsonString(SymbolLabel());
   payload += ",\"sourceSymbol\":" + JsonString(_Symbol);
   payload += ",\"serverTime\":" + IntegerToString((long)serverNow);
   payload += ",\"utcTime\":" + IntegerToString((long)gmtNow);
   payload += ",\"serverUtcOffsetSec\":" + IntegerToString(offsetSec);
   payload += ",\"sourceName\":" + JsonString("XM MT5 " + AccountInfoString(ACCOUNT_COMPANY));
   payload += ",\"bridgeVersion\":" + JsonString("jini-bridge-ea/1.0");
   payload += ",\"tick\":{\"bid\":" + JsonPrice(bid, digits) +
              ",\"ask\":" + JsonPrice(ask, digits) +
              ",\"spread\":" + DoubleToString(spread, digits) +
              ",\"time\":" + IntegerToString((long)tick.time) + "}";

   string depthJson;
   if(BuildDepth(depthJson))
      payload += ",\"depth\":" + depthJson;

   if(includeCandles)
   {
      string candlesJson;
      if(BuildCandles(candlesJson))
      {
         payload += ",\"candles\":" + candlesJson;
         g_lastCandlePush = serverNow;
      }
   }

   payload += "}";

   int status = SendJson(payload);
   if(status != 200 && status != -1)
      Print("JINI MT5 Bridge: push rejected HTTP ", status);
}

//+------------------------------------------------------------------+
int SendJsonTo(const string url, const string payload, const bool isAccountPush)
{
   string headers = "Content-Type: application/json\r\nAccept: application/json\r\n";
   if(StringLen(InpAuthToken) > 0)
      headers += "X-JINI-Bridge-Token: " + InpAuthToken + "\r\n";

   char post[];
   int copied = StringToCharArray(payload, post, 0, -1, CP_UTF8);
   if(copied > 0)
      ArrayResize(post, copied - 1); // drop terminating null

   char result[];
   string resultHeaders = "";

   ResetLastError();
   int status = WebRequest("POST", url, headers, 5000, post, result, resultHeaders);
   if(status == -1)
   {
      int err = GetLastError();
      if(isAccountPush)
      {
         if(!g_accountRequestWarned)
         {
            Print("JINI MT5 Bridge: account WebRequest failed, err=", err,
                  ". Add '", url, "' to Tools > Options > Expert Advisors > Allow WebRequest for listed URL.");
            g_accountRequestWarned = true;
         }
      }
      else if(!g_webRequestWarned)
      {
         Print("JINI MT5 Bridge: WebRequest failed, err=", err,
               ". Add '", url, "' to Tools > Options > Expert Advisors > Allow WebRequest for listed URL.");
         g_webRequestWarned = true;
      }
   }
   return status;
}

//+------------------------------------------------------------------+
int SendJson(const string payload)
{
   return SendJsonTo(InpServerUrl, payload, false);
}
//+------------------------------------------------------------------+
