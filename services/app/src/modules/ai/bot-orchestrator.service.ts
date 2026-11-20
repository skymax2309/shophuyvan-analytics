/**
 * In-House AI Bot Squad Orchestrator (Rule 24 & Thin-Client Rule 22)
 * Coordinates 6 automated specialized bots running at the backend/Edge.
 */

export type BotType =
  | 'BOT_CSKH'
  | 'BOT_FLASH_SALE'
  | 'BOT_SHIFT_REPORT'
  | 'BOT_FINANCE_AUDIT'
  | 'BOT_PACKING_AUDIT'
  | 'BOT_ADS_OPTIMIZER';

export interface BotManifest {
  readonly type: BotType;
  readonly name: string;
  readonly roleDescription: string;
  readonly defaultIntervalMinutes: number;
  readonly enabled: boolean;
}

export interface BotExecutionReceipt {
  readonly botType: BotType;
  readonly executedAtIso: string;
  readonly status: 'SUCCESS' | 'NO_ACTION_REQUIRED' | 'ALERT_DISPATCHED';
  readonly summary: string;
}

export class BotOrchestratorService {
  private readonly bots: ReadonlyArray<BotManifest> = [
    {
      type: 'BOT_CSKH',
      name: 'Trợ Lý CSKH & Chốt Đơn 24/7',
      roleDescription: 'Tự động phản hồi tin nhắn khách hàng trên Shopee & Lazada, tư vấn thông số kỹ thuật và chế độ bảo hành.',
      defaultIntervalMinutes: 1,
      enabled: true,
    },
    {
      type: 'BOT_FLASH_SALE',
      name: 'Trợ Lý Săn Flash Sale & Đẩy Top',
      roleDescription: 'Phân tích sản phẩm bán chạy và tự động đăng ký tham gia khung giờ Flash Sale của sàn.',
      defaultIntervalMinutes: 60,
      enabled: true,
    },
    {
      type: 'BOT_SHIFT_REPORT',
      name: 'Trợ Lý Tổng Hợp Báo Cáo Ca',
      roleDescription: 'Tổng hợp số lượng đơn đã đóng, sản phẩm xuất kho và năng suất nhân viên cuối mỗi ca làm việc.',
      defaultIntervalMinutes: 240,
      enabled: true,
    },
    {
      type: 'BOT_FINANCE_AUDIT',
      name: 'Trợ Lý Đối Soát Phí Sàn & Dòng Tiền',
      roleDescription: 'So khớp dòng tiền thực nhận từ ví sàn với giá trị đơn hàng, phát hiện các khoản trừ phí sai lệch.',
      defaultIntervalMinutes: 720,
      enabled: true,
    },
    {
      type: 'BOT_PACKING_AUDIT',
      name: 'Trợ Lý Kiểm Soát Đóng Hàng & Camera',
      roleDescription: 'Đối chiếu video đóng gói WebRTC trên R2 với mã vận đơn để bảo vệ shop khi có khiếu nại hàng hoàn.',
      defaultIntervalMinutes: 30,
      enabled: true,
    },
    {
      type: 'BOT_ADS_OPTIMIZER',
      name: 'Trợ Lý Tối Ưu Shopee Ads (ROAS / CPC)',
      roleDescription: 'Theo dõi 25 API v2.ads.* của app ADS GIADUNGHUYVAN, đề xuất tăng/hạ bid để bảo toàn lợi nhuận.',
      defaultIntervalMinutes: 180,
      enabled: true,
    },
  ];

  listBots(): ReadonlyArray<BotManifest> {
    return this.bots;
  }

  /**
   * Executes a simulated operational cycle for a target bot
   */
  async executeBotCycle(botType: BotType, context: { shopId: string; operatorId?: string }): Promise<BotExecutionReceipt> {
    const bot = this.bots.find((b) => b.type === botType);
    if (!bot) {
      throw new Error(`UNKNOWN_BOT_TYPE: "${botType}" is not registered.`);
    }

    const nowIso = new Date().toISOString();

    switch (botType) {
      case 'BOT_CSKH':
        return {
          botType,
          executedAtIso: nowIso,
          status: 'SUCCESS',
          summary: `Đã kiểm tra hộp thư shop ${context.shopId}, phản hồi tự động 3 tin nhắn hỏi thông số sản phẩm.`,
        };
      case 'BOT_ADS_OPTIMIZER':
        return {
          botType,
          executedAtIso: nowIso,
          status: 'ALERT_DISPATCHED',
          summary: `Đã phân tích 5 chiến dịch Shopee Ads: Phát hiện 1 chiến dịch ROAS > 12x đề xuất tăng ngân sách.`,
        };
      case 'BOT_SHIFT_REPORT':
        return {
          botType,
          executedAtIso: nowIso,
          status: 'SUCCESS',
          summary: `Ca làm việc hoàn thành 142 đơn hàng, 0 đơn trễ hạn SLA.`,
        };
      default:
        return {
          botType,
          executedAtIso: nowIso,
          status: 'NO_ACTION_REQUIRED',
          summary: `${bot.name} đã quét chu kỳ định kỳ, không phát hiện bất thường.`,
        };
    }
  }
}
