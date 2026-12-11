import {
    Injectable,
    InternalServerErrorException,
    BadGatewayException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleGenAI } from '@google/genai';

@Injectable()
export class GeminiService {
    private readonly genAI: GoogleGenAI;
    private readonly model: string;

    constructor(private readonly configService: ConfigService) {
        const apiKey = this.configService.get<string>('GEMINI_API_KEY');

        if (!apiKey) {
            throw new InternalServerErrorException(
                'Chưa cấu hình GEMINI_API_KEY trong file .env',
            );
        }

        this.model =
            this.configService.get<string>('GEMINI_MODEL') ||
            'gemini-3.8-flash';

        this.genAI = new GoogleGenAI({
            apiKey,
        });
    }

    /**
     * Gửi nội dung đến Gemini và nhận câu trả lời dạng văn bản.
     */
    async generateText(prompt: string): Promise<string> {
        try {
            const startTime = Date.now();

            const response = await this.genAI.models.generateContent({
                model: this.model,
                contents: prompt,
            });
            const endTime = Date.now();
            console.log(
                `Gemini response time: ${endTime - startTime} ms`,
            );
            
            const result = response.text;

            if (!result || !result.trim()) {
                throw new BadGatewayException(
                    'Gemini không trả về nội dung.',
                );
            }

            return result.trim();
        } catch (error) {
            if (error instanceof BadGatewayException) {
                throw error;
            }

            // Không trả thông tin API key hoặc lỗi nội bộ cho client.
            console.error('Gemini API request failed:', error);

            throw new BadGatewayException(
                'Không thể kết nối Gemini API. Vui lòng thử lại sau.',
            );
        }
    }
}
