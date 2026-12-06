#pragma once
#include <sys/stat.h>

#include <cstdio>
#include <ctime>
#include <fstream>
#include <sstream>
#include <string>

namespace utils {

class FileUtils {
public:
    static bool FileExists(const std::string& filepath) {
        struct stat st {};
        return stat(filepath.c_str(), &st) == 0 && S_ISREG(st.st_mode);
    }

    static bool ReadFileContent(const std::string& filepath, std::string& content) {
        std::ifstream file(filepath, std::ios::in | std::ios::binary);
        if (!file.is_open()) {
            return false;
        }
        std::ostringstream oss;
        oss << file.rdbuf();
        content = oss.str();
        return !file.bad();
    }

    static bool WriteFileContent(const std::string& filepath, const std::string& content) {
        std::ofstream file(filepath, std::ios::out | std::ios::binary | std::ios::trunc);
        if (!file.is_open()) {
            return false;
        }
        file.write(content.data(), static_cast<std::streamsize>(content.size()));
        file.flush();
        return file.good();
    }

    // 原子写入：先写入临时文件再 rename，避免写入中途失败或并发读到半截文件
    static bool WriteFileContentAtomic(const std::string& filepath, const std::string& content) {
        const std::string tmp_path = filepath + ".tmp";
        if (!WriteFileContent(tmp_path, content)) {
            std::remove(tmp_path.c_str());
            return false;
        }
        if (std::rename(tmp_path.c_str(), filepath.c_str()) != 0) {
            std::remove(tmp_path.c_str());
            return false;
        }
        return true;
    }

    static bool DeleteFile(const std::string& filepath) {
        return std::remove(filepath.c_str()) == 0;
    }

    static time_t GetFileModifyTime(const std::string& filepath) {
        struct stat fileStat {};
        if (stat(filepath.c_str(), &fileStat) == 0) {
            return fileStat.st_mtime;
        }
        return 0;
    }
};

}  // namespace utils
