#include "cfClient.h"

namespace suggest {
brpc::ChannelOptions CfClient::options;
brpc::Channel CfClient::codeforce_channel;
std::atomic<bool> CfClient::initialized_{false};
std::mutex CfClient::init_mutex_;
}  // namespace suggest
