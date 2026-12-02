#property strict
#property version   "1.10"
#property description "JIN local bridge: publish real broker OHLC, tick, account and open positions to UltimateAI LocalRouter (read-only)."

input string InpLocalRouterURL = "http://127.0.0.1:20200/api/trading/ohlc/ingest";
input string InpBrokerSymbol = ""; // Empty = chart symbol. Supports broker suffixes, e.g. XAUUSD.a.
input int    InpBarsPerTimeframe = 300;
input int    InpPublishSeconds = 1;

datetime g_lastPublish = 0;

string JIN_SymbolFor(string s)
{
   StringToUpper(s);
   if(StringFind(s, "XAUUSD") == 0 || StringFind(s, "GOLD") == 0) return "XAUUSD";
   if(StringFind(s, "BTCUSDT") == 0 || StringFind(s, "BTCUSD") == 0) return "BTCUSDT";
   if(StringFind(s, "ETHUSDT") == 0 || StringFind(s, "ETHUSD") == 0) return "ETHUSDT";
   if(StringFind(s, "EURUSD") == 0) return "EURUSD";
   if(StringFind(s, "GBPUSD") == 0) return "GBPUSD";
   if(StringFind(s, "US30") == 0 || StringFind(s, "DJI") == 0) return "US30";
   return s;
}

string JIN_Symbol()
{
   return JIN_SymbolFor(InpBrokerSymbol == "" ? _Symbol : InpBrokerSymbol);
}

string JsonNumber(double value)
{
   if(!MathIsValidNumber(value)) return "0";
   return DoubleToString(value, 8);
}

string JsonEscape(string value)
{
   string out = "";
   int len = StringLen(value);
   for(int i = 0; i < len; i++)
   {
      ushort c = StringGetCharacter(value, i);
      if(c == '"' || c == '\\')
      {
         out += "\\";
         out += ShortToString(c);
      }
      else if(c == '\n') out += "\\n";
      else if(c == '\r') out += "\\r";
      else if(c == '\t') out += "\\t";
      else if(c < 32) out += " ";
      else out += ShortToString(c);
   }
   return out;
}

string JsonBool(bool value)
{
   return value ? "true" : "false";
}

void AppendRates(string &json, ENUM_TIMEFRAMES tf, string tfName, string symbol)
{
   MqlRates rates[];
   ArraySetAsSeries(rates, true);
   int requested = MathMax(50, MathMin(InpBarsPerTimeframe, 500));
   int copied = CopyRates(InpBrokerSymbol == "" ? _Symbol : InpBrokerSymbol, tf, 0, requested, rates);
   if(copied <= 0)
   {
      Print("[JIN MT5 Bridge] CopyRates failed for ", tfName, " error=", GetLastError());
      return;
   }
   for(int i = copied - 1; i >= 0; i--)
   {
      if(StringLen(json) > 0) json += ",";
      json += "{\"symbol\":\"" + symbol + "\",\"timeframe\":\"" + tfName + "\",";
      json += "\"timestamp\":" + IntegerToString((long)rates[i].time) + ",";
      json += "\"open\":" + JsonNumber(rates[i].open) + ",";
      json += "\"high\":" + JsonNumber(rates[i].high) + ",";
      json += "\"low\":" + JsonNumber(rates[i].low) + ",";
      json += "\"close\":" + JsonNumber(rates[i].close) + ",";
      json += "\"volume\":" + JsonNumber((double)rates[i].tick_volume) + "}";
   }
}

string AccountJson()
{
   long tradeMode = AccountInfoInteger(ACCOUNT_TRADE_MODE);
   bool isDemo = (tradeMode == ACCOUNT_TRADE_MODE_DEMO || tradeMode == ACCOUNT_TRADE_MODE_CONTEST);
   string json = "{";
   json += "\"login\":" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + ",";
   json += "\"server\":\"" + JsonEscape(AccountInfoString(ACCOUNT_SERVER)) + "\",";
   json += "\"company\":\"" + JsonEscape(AccountInfoString(ACCOUNT_COMPANY)) + "\",";
   json += "\"name\":\"" + JsonEscape(AccountInfoString(ACCOUNT_NAME)) + "\",";
   json += "\"tradeMode\":" + IntegerToString(tradeMode) + ",";
   json += "\"isDemo\":" + JsonBool(isDemo) + ",";
   json += "\"balance\":" + JsonNumber(AccountInfoDouble(ACCOUNT_BALANCE)) + ",";
   json += "\"equity\":" + JsonNumber(AccountInfoDouble(ACCOUNT_EQUITY)) + ",";
   json += "\"margin\":" + JsonNumber(AccountInfoDouble(ACCOUNT_MARGIN)) + ",";
   json += "\"freeMargin\":" + JsonNumber(AccountInfoDouble(ACCOUNT_MARGIN_FREE)) + ",";
   json += "\"marginLevel\":" + JsonNumber(AccountInfoDouble(ACCOUNT_MARGIN_LEVEL)) + ",";
   json += "\"currency\":\"" + JsonEscape(AccountInfoString(ACCOUNT_CURRENCY)) + "\",";
   json += "\"leverage\":" + IntegerToString(AccountInfoInteger(ACCOUNT_LEVERAGE)) + ",";
   json += "\"tradeAllowed\":" + JsonBool(AccountInfoInteger(ACCOUNT_TRADE_ALLOWED) != 0) + ",";
   json += "\"tradeExpert\":" + JsonBool(AccountInfoInteger(ACCOUNT_TRADE_EXPERT) != 0) + ",";
   json += "\"utcTime\":" + IntegerToString((long)TimeGMT()) + ",";
   json += "\"serverTime\":" + IntegerToString((long)TimeTradeServer()) + ",";
   json += "\"serverUtcOffsetSec\":" + IntegerToString((long)TimeTradeServer() - (long)TimeGMT()) + ",";
   json += "\"timestamp\":\"" + TimeToString(TimeCurrent(), TIME_DATE | TIME_MINUTES | TIME_SECONDS) + "\"";
   json += "}";
   return json;
}

string PositionsJson()
{
   string json = "[";
   bool first = true;
   int total = PositionsTotal();
   for(int i = 0; i < total; i++)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      string brokerSymbol = PositionGetString(POSITION_SYMBOL);
      string jiniSymbol = JIN_SymbolFor(brokerSymbol);
      long posType = PositionGetInteger(POSITION_TYPE);
      string side = (posType == POSITION_TYPE_BUY) ? "BUY" : "SELL";
      long magic = PositionGetInteger(POSITION_MAGIC);
      long posTime = PositionGetInteger(POSITION_TIME);
      long posId = PositionGetInteger(POSITION_IDENTIFIER);
      if(!first) json += ",";
      first = false;
      json += "{";
      json += "\"ticket\":" + IntegerToString((long)ticket) + ",";
      json += "\"identifier\":" + IntegerToString(posId) + ",";
      json += "\"symbol\":\"" + JsonEscape(jiniSymbol) + "\",";
      json += "\"brokerSymbol\":\"" + JsonEscape(brokerSymbol) + "\",";
      json += "\"side\":\"" + side + "\",";
      json += "\"volume\":" + JsonNumber(PositionGetDouble(POSITION_VOLUME)) + ",";
      json += "\"entryPrice\":" + JsonNumber(PositionGetDouble(POSITION_PRICE_OPEN)) + ",";
      json += "\"currentPrice\":" + JsonNumber(PositionGetDouble(POSITION_PRICE_CURRENT)) + ",";
      json += "\"stopLoss\":" + JsonNumber(PositionGetDouble(POSITION_SL)) + ",";
      json += "\"takeProfit\":" + JsonNumber(PositionGetDouble(POSITION_TP)) + ",";
      json += "\"profit\":" + JsonNumber(PositionGetDouble(POSITION_PROFIT)) + ",";
      json += "\"swap\":" + JsonNumber(PositionGetDouble(POSITION_SWAP)) + ",";
      // MT5 has no per-position commission field. Send null, never a fake 0.
      json += "\"commission\":null,";
      json += "\"openTime\":" + IntegerToString(posTime) + ",";
      json += "\"magic\":" + IntegerToString(magic) + ",";
      json += "\"comment\":\"" + JsonEscape(PositionGetString(POSITION_COMMENT)) + "\"";
      json += "}";
   }
   json += "]";
   return json;
}

void Publish()
{
   g_lastPublish = TimeCurrent();
   string symbol = JIN_Symbol();
   string candles = "";
   string brokerSymbol = InpBrokerSymbol == "" ? _Symbol : InpBrokerSymbol;
   AppendRates(candles, PERIOD_D1, "D1", symbol);
   AppendRates(candles, PERIOD_H4, "H4", symbol);
   AppendRates(candles, PERIOD_H1, "H1", symbol);
   AppendRates(candles, PERIOD_M15, "M15", symbol);
   AppendRates(candles, PERIOD_M5, "M5", symbol);
   AppendRates(candles, PERIOD_M1, "M1", symbol);

   MqlTick tick;
   string ticks = "";
   if(SymbolInfoTick(brokerSymbol, tick))
      ticks = "{\"symbol\":\"" + symbol + "\",\"bid\":" + JsonNumber(tick.bid) +
              ",\"ask\":" + JsonNumber(tick.ask) + "}";

   string payload = "{\"candles\":[" + candles + "],\"ticks\":[" + ticks + "]," +
                    "\"account\":" + AccountJson() + "," +
                    "\"positions\":" + PositionsJson() + "}";
   char post[], response[];
   string responseHeaders;
   int bytes = StringToCharArray(payload, post, 0, WHOLE_ARRAY, CP_UTF8);
   if(bytes > 0) ArrayResize(post, bytes - 1);
   ResetLastError();
   int status = WebRequest("POST", InpLocalRouterURL, "Content-Type: application/json\r\n", 4000, post, response, responseHeaders);
   if(status == -1)
   {
      Print("[JIN MT5 Bridge] WebRequest failed. In MT5 open Tools > Options > Expert Advisors and allow URL http://127.0.0.1:20200. Error=", GetLastError());
      return;
   }
   string body = CharArrayToString(response, 0, -1, CP_UTF8);
   if(status < 200 || status >= 300) Print("[JIN MT5 Bridge] LocalRouter HTTP ", status, ": ", body);
}

int OnInit()
{
   int intervalSec = MathMax(1, InpPublishSeconds);
   EventSetTimer(intervalSec);
   Print("[JIN MT5 Bridge] Started read-only publisher for broker symbol ", (InpBrokerSymbol == "" ? _Symbol : InpBrokerSymbol),
         " (interval: ", intervalSec, "s). Publishing OHLC, tick, account and ", PositionsTotal(), " open positions.");
   Publish();
   return INIT_SUCCEEDED;
}
void OnDeinit(const int reason) { EventKillTimer(); }
void OnTimer()
{
   if(TimeCurrent() - g_lastPublish >= MathMax(1, InpPublishSeconds))
      Publish();
}
void OnTick()
{
   if(TimeCurrent() - g_lastPublish >= MathMax(1, InpPublishSeconds))
      Publish();
}
